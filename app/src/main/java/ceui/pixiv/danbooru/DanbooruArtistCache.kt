package ceui.pixiv.danbooru

import com.tencent.mmkv.MMKV

/**
 * Pixiv 작가별 Danbooru AI 판정 캐시 레코드.
 *
 * @property pixivUserId Pixiv 작가 UID
 * @property danbooruArtistId 매칭된 Danbooru 작가 ID (미등록 시 null)
 * @property isAi 위키 본문에 ai-generated / ai-assisted 포함 여부
 * @property checkedAtMs 마지막 확인(또는 재확인) 시각 (epoch millis)
 */
data class DanbooruArtistRecord(
    val pixivUserId: Long,
    val danbooruArtistId: Long?,
    val isAi: Boolean,
    val checkedAtMs: Long,
) {
    fun encode(): String = "${danbooruArtistId ?: ""}|${if (isAi) 1 else 0}|$checkedAtMs"

    companion object {
        fun decode(pixivUserId: Long, raw: String?): DanbooruArtistRecord? {
            if (raw.isNullOrBlank()) return null
            val parts = raw.split('|')
            if (parts.size != 3) return null
            val danbooruId = parts[0].takeIf { it.isNotEmpty() }?.toLongOrNull()
            val isAi = parts[1] == "1"
            val checkedAtMs = parts[2].toLongOrNull() ?: return null
            return DanbooruArtistRecord(
                pixivUserId = pixivUserId,
                danbooruArtistId = danbooruId,
                isAi = isAi,
                checkedAtMs = checkedAtMs,
            )
        }
    }
}

interface DanbooruArtistStore {
    fun get(pixivUserId: Long): DanbooruArtistRecord?
    fun put(record: DanbooruArtistRecord)
    fun getAll(): List<DanbooruArtistRecord>
    fun remove(pixivUserId: Long)
    fun clear()
}

/**
 * MMKV 기반의 영구 작가 캐시. 목록 필터링 핫패스에서 동기 읽기가 가능하도록 O(1) 키 조회를 사용한다.
 */
object MmkvDanbooruArtistStore : DanbooruArtistStore {
    private const val MMKV_ID = "danbooru_artist_cache_v2"
    private val store: MMKV by lazy { MMKV.mmkvWithID(MMKV_ID) }

    override fun get(pixivUserId: Long): DanbooruArtistRecord? {
        if (pixivUserId <= 0L) return null
        return DanbooruArtistRecord.decode(pixivUserId, store.decodeString(pixivUserId.toString()))
    }

    override fun put(record: DanbooruArtistRecord) {
        if (record.pixivUserId <= 0L) return
        store.encode(record.pixivUserId.toString(), record.encode())
    }

    override fun getAll(): List<DanbooruArtistRecord> {
        val keys = store.allKeys() ?: return emptyList()
        return keys.mapNotNull { key ->
            val uid = key.toLongOrNull() ?: return@mapNotNull null
            DanbooruArtistRecord.decode(uid, store.decodeString(key))
        }.sortedWith(compareByDescending<DanbooruArtistRecord> { it.isAi }.thenByDescending { it.checkedAtMs })
    }

    override fun remove(pixivUserId: Long) {
        if (pixivUserId <= 0L) return
        store.removeValueForKey(pixivUserId.toString())
    }

    override fun clear() {
        store.clearAll()
    }
}
