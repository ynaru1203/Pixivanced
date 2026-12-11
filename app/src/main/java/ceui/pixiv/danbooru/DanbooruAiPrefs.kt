package ceui.pixiv.danbooru

import com.tencent.mmkv.MMKV

/**
 * Danbooru AI 작가 탐지 설정 및 선택적 인증 정보(login / api_key)를 저장하는 로컬 저장소.
 */
object DanbooruAiPrefs {

    private const val MMKV_ID = "danbooru_ai_v1"
    private const val KEY_ENABLED = "enabled"
    private const val KEY_LOGIN = "login"
    private const val KEY_API_KEY = "api_key"

    private val store: MMKV by lazy { MMKV.mmkvWithID(MMKV_ID) }

    var isEnabled: Boolean
        get() = store.decodeBool(KEY_ENABLED, false)
        set(value) {
            store.encode(KEY_ENABLED, value)
        }

    var login: String
        get() = store.decodeString(KEY_LOGIN, "") ?: ""
        set(value) {
            store.encode(KEY_LOGIN, value.trim())
        }

    var apiKey: String
        get() = store.decodeString(KEY_API_KEY, "") ?: ""
        set(value) {
            store.encode(KEY_API_KEY, value.trim())
        }

    fun hasCredentials(): Boolean = login.isNotBlank() && apiKey.isNotBlank()
}
