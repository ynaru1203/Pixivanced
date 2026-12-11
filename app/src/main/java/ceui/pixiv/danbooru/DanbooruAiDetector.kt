package ceui.pixiv.danbooru

import android.net.Uri
import android.os.Handler
import android.os.Looper
import androidx.lifecycle.LiveData
import androidx.lifecycle.MutableLiveData
import ceui.lisa.R
import ceui.lisa.activities.Shaft
import com.google.gson.Gson
import com.google.gson.annotations.SerializedName
import com.google.gson.reflect.TypeToken
import com.hjq.toast.Toaster
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.launch
import okhttp3.Credentials
import okhttp3.OkHttpClient
import okhttp3.Request
import timber.log.Timber
import java.util.Collections
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicLong

/**
 * Danbooru 작가 위키 기반 AI 작가 탐지기.
 *
 * - 목록 조회 시: 이미 캐시된 작가는 재요청하지 않고 캐시된 [DanbooruArtistRecord.isAi]만 사용한다.
 *   미저장 작가만 속도 제한 큐에 넣어 천천히 조회한 뒤 결과를 저장한다.
 * - 재확인(일러스트 탭 / 작가 상세 진입): AI가 아닌 작가(`isAi == false`)에 한해
 *   동일 작가당 하루(24시간)에 최대 1회만 재확인하며, AI로 판정되면 팝업으로 알린다.
 */
object DanbooruAiDetector {

    const val ONE_DAY_MS = 24L * 60L * 60L * 1000L
    private const val REQUEST_INTERVAL_MS = 900L
    private const val RATE_LIMIT_BACKOFF_MS = 30_000L
    private const val ERROR_TOAST_COOLDOWN_MS = 20_000L

    private val gson = Gson()
    private val artistListType = object : TypeToken<List<DanbooruArtistDto>>() {}.type
    private val wikiListType = object : TypeToken<List<DanbooruWikiPageDto>>() {}.type

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val queue = Channel<QueueItem>(capacity = Channel.UNLIMITED)
    private val queuedOrInFlight = Collections.synchronizedSet(mutableSetOf<Long>())
    private val lastErrorToastMs = AtomicLong(0L)
    private val mainHandler by lazy { Handler(Looper.getMainLooper()) }

    private val revisionCounter = AtomicLong(0L)
    private val _revisionLive = MutableLiveData(0L)
    val revisionLive: LiveData<Long> = _revisionLive

    private val _detectedAiArtists = MutableSharedFlow<Long>(extraBufferCapacity = 64)
    val detectedAiArtists: SharedFlow<Long> = _detectedAiArtists.asSharedFlow()

    private val client: OkHttpClient by lazy {
        OkHttpClient.Builder()
            .connectTimeout(10, TimeUnit.SECONDS)
            .readTimeout(15, TimeUnit.SECONDS)
            .build()
    }

    init {
        scope.launch {
            for (item in queue) {
                try {
                    val outcome = fetchAndStore(item)
                    if (outcome == FetchOutcome.RATE_LIMITED) {
                        delay(RATE_LIMIT_BACKOFF_MS)
                    } else {
                        delay(REQUEST_INTERVAL_MS)
                    }
                } catch (t: Throwable) {
                    Timber.w(t, "Danbooru AI check failed for pixivUserId=%d", item.pixivUserId)
                    showErrorToast(t.message ?: t.javaClass.simpleName)
                    delay(REQUEST_INTERVAL_MS)
                } finally {
                    queuedOrInFlight.remove(item.pixivUserId)
                }
            }
        }
    }

    /**
     * 목록/카드 판정용 동기 조회.
     * 이미 저장된 작가면 캐시된 AI 여부를 반환하고, 미저장 작가면 백그라운드 확인을 예약한다.
     */
    fun isAiArtist(pixivUserId: Long): Boolean {
        if (!DanbooruAiPrefs.isEnabled || pixivUserId <= 0L) return false
        val cached = MmkvDanbooruArtistStore.get(pixivUserId)
        if (cached != null) {
            return cached.isAi
        }
        enqueueIfNotActive(pixivUserId, isRecheck = false)
        return false
    }

    /** 목록에서 일러스트를 탭했을 때 호출. AI 미사용 작가만 하루 1회 재확인한다. */
    fun onIllustClicked(pixivUserId: Long) {
        maybeRecheck(pixivUserId)
    }

    /** 작가 상세 페이지 진입 시 호출. AI 미사용 작가만 하루 1회 재확인한다. */
    fun onArtistDetailOpened(pixivUserId: Long) {
        maybeRecheck(pixivUserId)
    }

    fun maybeRecheck(
        pixivUserId: Long,
        nowMs: Long = System.currentTimeMillis(),
        store: DanbooruArtistStore = MmkvDanbooruArtistStore,
        enabled: Boolean = DanbooruAiPrefs.isEnabled,
    ): Boolean {
        if (!enabled || pixivUserId <= 0L) return false
        val existing = store.get(pixivUserId)
        if (!shouldRecheckRecord(existing, nowMs)) return false
        enqueueIfNotActive(pixivUserId, isRecheck = existing != null)
        return true
    }

    fun notifyCacheChanged() {
        _revisionLive.postValue(revisionCounter.incrementAndGet())
    }

    private fun enqueueIfNotActive(pixivUserId: Long, isRecheck: Boolean) {
        if (queuedOrInFlight.add(pixivUserId)) {
            queue.trySend(QueueItem(pixivUserId, isRecheck))
        }
    }

    private fun buildRequest(url: String): Request {
        val reqBuilder = Request.Builder()
            .url(url)
            .header("User-Agent", "Pixivanced/1.0")
        if (DanbooruAiPrefs.hasCredentials()) {
            reqBuilder.header(
                "Authorization",
                Credentials.basic(DanbooruAiPrefs.login, DanbooruAiPrefs.apiKey),
            )
        }
        return reqBuilder.build()
    }

    private suspend fun fetchAndStore(item: QueueItem): FetchOutcome {
        if (!DanbooruAiPrefs.isEnabled) return FetchOutcome.SKIPPED
        val pixivUserId = item.pixivUserId
        val artistUrl = buildArtistLookupUrl(pixivUserId)

        var firstArtist: DanbooruArtistDto? = null
        client.newCall(buildRequest(artistUrl)).execute().use { response ->
            if (response.code == 429 || response.code == 503) {
                Timber.w("Danbooru rate limited (%d) for pixivUserId=%d", response.code, pixivUserId)
                showRateLimitToast(response.code)
                return FetchOutcome.RATE_LIMITED
            }
            if (!response.isSuccessful) {
                Timber.w("Danbooru HTTP %d for pixivUserId=%d", response.code, pixivUserId)
                showErrorToast("HTTP ${response.code}")
                return FetchOutcome.ERROR
            }
            val json = response.body?.string().orEmpty()
            val artists: List<DanbooruArtistDto> = runCatching {
                gson.fromJson<List<DanbooruArtistDto>>(json, artistListType) ?: emptyList()
            }.getOrElse {
                Timber.w(it, "Failed to parse Danbooru artist JSON for pixivUserId=%d", pixivUserId)
                showErrorToast("JSON parse error")
                return FetchOutcome.ERROR
            }
            firstArtist = artists.firstOrNull()
        }

        var wikiBody = firstArtist?.wikiPage?.body
        val artistName = firstArtist?.name
        if (firstArtist != null && wikiBody == null && !artistName.isNullOrBlank()) {
            delay(REQUEST_INTERVAL_MS)
            val wikiUrl = buildWikiLookupUrl(artistName)
            client.newCall(buildRequest(wikiUrl)).execute().use { wikiResponse ->
                if (wikiResponse.code == 429 || wikiResponse.code == 503) {
                    Timber.w("Danbooru wiki rate limited (%d) for %s", wikiResponse.code, artistName)
                    showRateLimitToast(wikiResponse.code)
                    return FetchOutcome.RATE_LIMITED
                }
                if (!wikiResponse.isSuccessful) {
                    Timber.w("Danbooru wiki HTTP %d for %s", wikiResponse.code, artistName)
                    showErrorToast("HTTP ${wikiResponse.code}")
                    return FetchOutcome.ERROR
                }
                val wikiJson = wikiResponse.body?.string().orEmpty()
                val wikis: List<DanbooruWikiPageDto> = runCatching {
                    gson.fromJson<List<DanbooruWikiPageDto>>(wikiJson, wikiListType) ?: emptyList()
                }.getOrElse {
                    Timber.w(it, "Failed to parse Danbooru wiki JSON for %s", artistName)
                    showErrorToast("JSON parse error")
                    return FetchOutcome.ERROR
                }
                wikiBody = wikis.firstOrNull()?.body
            }
        }

        val isAi = containsAiMarker(wikiBody)
        val record = DanbooruArtistRecord(
            pixivUserId = pixivUserId,
            danbooruArtistId = firstArtist?.id,
            isAi = isAi,
            checkedAtMs = System.currentTimeMillis(),
        )
        MmkvDanbooruArtistStore.put(record)
        if (isAi) {
            _detectedAiArtists.tryEmit(pixivUserId)
            _revisionLive.postValue(revisionCounter.incrementAndGet())
            if (item.isRecheck) {
                showPopup(R.string.danbooru_recheck_ai_detected)
            }
        }
        return FetchOutcome.OK
    }

    private fun showPopup(resId: Int, vararg args: Any) {
        val ctx = Shaft.getContext() ?: return
        val message = if (args.isEmpty()) ctx.getString(resId) else ctx.getString(resId, *args)
        mainHandler.post {
            Toaster.show(message)
        }
    }

    private fun showErrorToast(detail: String) {
        val now = System.currentTimeMillis()
        val prev = lastErrorToastMs.get()
        if (now - prev < ERROR_TOAST_COOLDOWN_MS) return
        if (lastErrorToastMs.compareAndSet(prev, now)) {
            showPopup(R.string.danbooru_check_error, detail)
        }
    }

    private fun showRateLimitToast(code: Int) {
        val now = System.currentTimeMillis()
        val prev = lastErrorToastMs.get()
        if (now - prev < ERROR_TOAST_COOLDOWN_MS) return
        if (lastErrorToastMs.compareAndSet(prev, now)) {
            showPopup(R.string.danbooru_check_rate_limited, code)
        }
    }

    internal fun buildArtistLookupUrl(pixivUserId: Long): String =
        "https://danbooru.donmai.us/artists.json?search[url_matches]=https://www.pixiv.net/users/$pixivUserId&only=id,name,wiki_page"

    internal fun buildWikiLookupUrl(artistName: String): String =
        "https://danbooru.donmai.us/wiki_pages.json?search[title]=${Uri.encode(artistName)}"

    internal fun containsAiMarker(wikiBody: String?): Boolean {
        if (wikiBody.isNullOrBlank()) return false
        return wikiBody.contains("ai-generated", ignoreCase = true) ||
            wikiBody.contains("ai-assisted", ignoreCase = true)
    }

    internal fun shouldRecheckRecord(
        existing: DanbooruArtistRecord?,
        nowMs: Long,
    ): Boolean {
        if (existing == null) return true
        if (existing.isAi) return false
        return (nowMs - existing.checkedAtMs) >= ONE_DAY_MS
    }

    private data class QueueItem(
        val pixivUserId: Long,
        val isRecheck: Boolean,
    )

    private enum class FetchOutcome {
        OK,
        RATE_LIMITED,
        ERROR,
        SKIPPED,
    }

    private data class DanbooruArtistDto(
        @SerializedName("id") val id: Long? = null,
        @SerializedName("name") val name: String? = null,
        @SerializedName("wiki_page") val wikiPage: DanbooruWikiPageDto? = null,
    )

    private data class DanbooruWikiPageDto(
        @SerializedName("body") val body: String? = null,
    )
}
