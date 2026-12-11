# Pixivanced의 shaft-api-v2 채팅 WebSocket 연동 가이드

서버 @ HEAD `e1c7a01` 이후 + R1-R7 견고성 패치 세트(per-uid 연결 cap,
strict to_uid 검증, 실시간 display_name, Map iteration 스냅샷, closeChatDb
원자성, 파일명 broker→router 변경) 기준입니다.
소스 코드: `shaft-api-v2/src/chat/{db,router,auth,ws,routes,threadId}.js`.
클라이언트 프레임워크는 `websocket/src/main/java/ceui/pixiv/websocket/`(독립 library module `:websocket`)에 구현되어 있으며, 채팅 연동 계층은 `app/src/main/java/ceui/pixiv/chat/`에 위치합니다.

이 문서는 **서버 계약** — 프레임 규격, 인증, 하트비트, 에러 코드, HTTP 연동 — 및
이를 기존 `WebSocketAuthProvider` / `RobustWebSocketClient` /
`ChatMessageStream` 추상화에 매핑하는 방법을 설명합니다.

---

## 0. 한눈에 보기

- 앱 하나당 **단일** WS 연결을 사용하며, 핸드셰이크 성공(`hello` 수신) 후 **자동으로 수신**:
  - 모든 `room: "global"` 공개방 브로드캐스트 — ⚠️ 서버는 핸드셰이크 시 전달되는 `v`(client versionCode)로
    version-gate를 적용합니다: `v`가 누락되었거나 기준보다 낮은 구버전 클라이언트에는 global을 **전송하지 않음**(§2.1 참조)
  - `to_uid`가 자신을 가리키는 모든 1:1 메시지(해당 채팅방을 "열어 두었는지" 여부와 무관)
- 클라이언트는 **sub / unsub 프레임을 보내지 않으며**, 서버가 `uid` 기준으로 라우팅하므로 연결 즉시 수신합니다
- 메시지 전송: `{kind:"msg", to_uid:X, client_msg_id, text}`(1:1) 또는
  `{kind:"msg", room:"global", client_msg_id, text}`(공개)
- 서버는 `(uid, client_msg_id)` UNIQUE 제약으로 중복을 제거하여 DB에 저장하며, **클라이언트도 반드시 `client_msg_id` 기준으로 중복 제거 렌더링을 해야 합니다**

---

## 1. 연결 생명주기

```
클라이언트                                                  서버
  │                                                      │
  │  HTTP GET /api/v1/chat/ws?uid=&ts=&sig=  ────────→  │
  │                                                      │ verifyHandshake
  │  ←────────── 101 Switching Protocols ─────────────  │ router.register(uid, cb)
  │                                                      │
  │  ←──────── {"kind":"hello",uid,display_name,...}  ─ │  ★ 첫 프레임은 항상 hello
  │                                                      │  (UI는 이때 Connected로 전환)
  │                                                      │
  │  →  {"kind":"msg",to_uid:X|room:"global",         │
  │       client_msg_id,text,illust_id?}              │
  │  ←  {"kind":"msg",room,uid,display_name,            │ broker.deliverToUid 또는 deliverToAll
  │       client_msg_id,text,ts,illust_id?}             │ enqueueMessage 비동기 DB 저장
  │                                                      │
  │  ←  {"kind":"msg",...}  (다른 사용자 → 나)           │
  │                                                      │
  │  ←  {"kind":"err",code:"..."}  (프로토콜/속도제한/검증 오류) │ ★ 연결 유지
  │                                                      │
  │  ↕  RFC 6455 ping/pong (OkHttp pingInterval 자동)    │
  │                                                      │
  │ 네 가지 close 유형:                                   │
  │ (A) ws.close(1000) 클라이언트 능동 종료 → 정상 협상 종료 ─→ │
  │ (B) server raw.terminate() 강제 종료 ──────────────   │ ← 하트비트/백프레셔/shutdown
  │     onClose(1006, "")                                │
  │ (C) server ws.close(1008, "replaced") ──────────     │ ← 중복 로그인 밀어내기(§1.1 참조)
  │     onClose(1008, "replaced")                        │
  │ (D) TCP 예외 (NAT / 네트워크 단절)                     │
  │     onFailure(IOException)                           │
```

**핵심 불변 조건**:

- ★ `hello`는 항상 서버가 보내는 **첫 번째 프레임**입니다. OkHttp `onOpen` 콜백만으로는 "연결 완료"로 간주하지 않으며, `hello`를 수신해야 비로소 연결된 것입니다
- 서버 측 연결 종료에는 두 가지 경로가 있으며 **구분해서 처리해야 합니다**:
  - **`terminate()` → onClose(1006, "")** — 하트비트/백프레셔/shutdown/TCP 예외이므로 **재연결 플로우를 진행**합니다
  - **`close(1008, "replaced")` → onClose(1008, "replaced")** — 동일 uid 중복 로그인 밀어내기(§1.1 참조)이므로 **즉시 재연결하지 않습니다**
- WS는 **무상태 세션**입니다 — 재연결 후 서버가 단절 기간의 메시지를 재전송하지 않으므로, 클라이언트가 `/history?room=...&before=...`로 능동 보충해야 합니다
- **더 이상 sub/unsub 프레임은 없습니다**. 카카오톡 / Telegram / WhatsApp과 마찬가지로 연결 즉시 수신합니다

### 1.1 동일 uid 동시 연결 상한(중복 로그인 밀어내기)

서버는 uid당 최대 **5개**의 동시 WS 연결을 유지합니다(`CHAT_MAX_CONNS_PER_UID` 환경 변수로 조정 가능).
상한을 초과하면 **가장 오래된 연결을 제거**(Set 삽입 순서 = LRU)하며, 제거된 연결은 다음을 수신합니다:

```
onClose(code=1008, reason="replaced")
```

설계 이유:
- **1이 아닌 5인 이유**: "재연결 과도 상태"(이전 연결의 onClose가 router에 아직 전달되기 전에 새 연결이 수립된 상태)에서 1~2개의 공존 창을 허용하고, 향후 "모바일 + 데스크톱 + 웹"을 위한 여유분 3개를 남기기 위함입니다
- **최신이 아닌 가장 오래된 연결을 끊는 이유**: "방금 조작한 기기가 살아 있어야 한다"는 사용자 기대에 부합합니다
- **클라이언트에서 1008 "replaced" 식별**: UI에 "다른 기기에서 계정에 로그인하여 현재 세션이 종료되었습니다"를 안내하고 **즉시 재연결하지 마세요** — 그렇지 않으면 양쪽 기기가 서로를 무한히 밀어내는 thrashing이 발생합니다. 사용자가 명시적으로 "이 기기로 전환"을 누른 뒤 재연결하는 방식을 권장합니다

`shaft_chat_conns_evicted_total` 메트릭이 연결 제거 횟수를 기록하므로 비정상적인 다중 기기 로그인 행위를 관측할 수 있습니다.

---

## 2. 인증(HMAC over `uid|ts`)

### 2.1 서명 규칙

```
핸드셰이크 URL:
  ws://host:8080/api/v1/chat/ws?uid=<long>&ts=<unix_ms>&sig=<hmac_hex>&v=<versionCode>

sig = HMAC_SHA256_HEX(
  key  = native SHAFT_EVENTS_HMAC UTF-8 bytes,               // hex 디코딩이 아닌 ASCII 바이트
  data = "${uid}|${ts}".toByteArray(UTF_8),                 // 주의: v는 서명에 포함되지 않음
)
```

비밀 키는 `BuildConfig`나 JVM 문자열 상수에 포함되지 않습니다. 빌드 태스크가 Gradle property / 환경 변수에서
`SHAFT_EVENTS_HMAC`를 읽어 매번 새로운 랜덤 마스크로 `app/build/`에만 존재하는 C++ 헤더를 생성하며, 최종적으로
`libshaft_secrets.so`가 한 번의 서명 동안 복원·사용 후 즉시 0으로 초기화합니다. 클라이언트는 여전히 신뢰할 수 없는 환경이므로, 프로토콜 업그레이드가 가능하다면 APK에 공유 비밀 키를 장기 보관하는 대신 서버가 기기 무결성을 검증한 뒤 단기 자격 증명을 발급하는 방식을 우선 권장합니다.

자주 겪는 함정 4가지:

1. **key는 ASCII 바이트입니다**(키 hex 문자열 자체의 UTF-8 인코딩이며, hex 디코딩된 32바이트가 아님)
2. **`|`는 ASCII 0x7C입니다**
3. **ts는 `String(System.currentTimeMillis())`를 사용합니다** — 엄격한 13자리 10진수여야 하며 **`.0` / 과학적 표기법 / 선행 공백을 포함하면 안 됩니다**. 서버는 query에서 받은 *문자열 원문 그대로* HMAC에 입력하며 `Number()` 변환 후 `toString()`하지 않습니다
4. 출력 hex는 **소문자**입니다

서버 `ts` 정규식: `/^[1-9][0-9]{12,13}$/`, 현재 시각과의 오차 ≤ 60s.

#### `v`(client versionCode) — 공개방 버전별 전송을 위한 서버 계약

`v`는 클라이언트 앱의 `BuildConfig.VERSION_CODE`로, **핸드셰이크 URL에 평문 query로 추가**되며
**sig에는 포함되지 않습니다**. 이렇게 해야 하위 호환성이 보장됩니다: 운영 중인 서버는 `uid|ts`의 sig만 검증하고 알 수 없는 query를 무시하므로, 새 클라이언트가 먼저 `v`를 보내고 서버가 나중에 `v`를 읽도록 배포되더라도 그 사이에 새 클라이언트가 차단되지 않습니다.

**서버에서 구현해야 할 gate(broker/router의 `deliverToAll`/global fan-out 지점):**

- `v >= GLOBAL_MIN_VERSION`인 연결에만 `room:"global"` 브로드캐스트를 전송합니다;
- `v`가 누락되었거나 `< GLOBAL_MIN_VERSION`(즉, 기존에 배포된 모든 버전은 `v`를 보내지 않음)인 경우 → **global을 전송하지 않습니다**;
- 1:1(`to_uid`) 전송은 영향을 받지 않습니다.

`GLOBAL_MIN_VERSION`은 **"기본 꺼짐 + 토글 gate"가 적용된 첫 번째 클라이언트 versionCode**
(즉, 40740 이후의 새 버전 번호)로 설정합니다. 이는 **이미 동결된 구버전 클라이언트**가 "무조건 공개 채팅
push 배너를 띄우는 현상"을 막을 수 있는 유일한 수단입니다 — 구버전 클라이언트는 수신하면 바로 배너를 띄우며 수정할 수 없으므로 아예 수신하지 못하게 해야 합니다. 매번 재배포하지 않고도 기준을 높일 수 있도록 `GLOBAL_MIN_VERSION`을 서버에서 핫 리로드 가능한 설정으로 두는 것을 권장합니다.

> `v`는 인증 수단이 아닌 feature-gate 힌트이므로 리패키징으로 위조될 수 있습니다. 하지만 구버전 클라이언트는 동결되어 있고 애초에 `v`를 전송하지 않으므로 위협 모델에 해당하지 않으며, 서명에 포함하지 않는 것은 타당한 트레이드오프입니다.

### 2.2 핸드셰이크 실패 응답

| HTTP | body | 의미 / 처리 |
|---|---|---|
| 101 | switching protocols | 핸드셰이크 성공, `hello` 프레임 대기 |
| 401 | `{"error":"bad_uid"}` | uid가 0으로 시작하지 않는 10진수가 아니거나 uint64 범위를 벗어남 |
| 401 | `{"error":"bad_ts"}` | ts 형식 불일치 |
| 401 | `{"error":"ts_skew"}` | 클라이언트 시계 오차 > 60s, **재시도로 해결되지 않으므로** 사용자에게 시간 동기화 안내 |
| 401 | `{"error":"bad_sig"}` | 서명 불일치(키 불일치 / ts canonicalization 불일치) |
| 429 | `{"error":"rate_limited","scope":"ip","retryAfterSeconds":N}` | 동일 IP > 200회/분, N초 대기 후 재시도, **즉시 재시도 루프 금지** |
| 503 | `{"error":"shutting_down"}` | 서버 graceful shutdown 중, 5–10초 후 재연결 |

> ⚠️ 인증은 **query string만 확인**하며 header / cookie는 읽지 않습니다. OkHttp로 WS를 작성할 때 습관적으로 `addHeader("Authorization", ...)`를 넣기 쉬운데 서버는 이를 무시합니다.

### 2.3 `WebSocketAuthProvider` 연동

```kotlin
class ShaftHmacAuthProvider(
    private val baseHttpUrl: String,            // BuildConfig.SHAFT_EVENTS_BASE_URL
    private val uidProvider: () -> Long,        // 현재 로그인한 사용자의 pixiv uid
    private val appVersionCode: Int,            // BuildConfig.VERSION_CODE
) : WebSocketAuthProvider {

    override fun nextRequest(): Request {
        val uid = uidProvider()
        require(uid > 0L) { "uid not initialised (not logged in?)" }
        val ts  = System.currentTimeMillis().toString()
        val sig = ShaftHmac.signHex("$uid|$ts")  // uid|ts만 서명; 비밀 키는 native 계층을 벗어나지 않음
        val url = deriveWsBase(baseHttpUrl) +
            "/api/v1/chat/ws?uid=$uid&ts=$ts&sig=$sig&v=$appVersionCode"
        return Request.Builder().url(url).build()
    }
}

private fun deriveWsBase(httpBase: String): String =
    httpBase.removeSuffix("/")
        .replaceFirst("https://", "wss://")
        .replaceFirst("http://", "ws://")
```

모든 호출은 일괄적으로 `app/src/main/java/ceui/pixiv/shaftapi/ShaftHmac.kt`를 거치며, 서명 구현은
`libshaft_secrets.so`에 있습니다. JVM HMAC을 별도로 작성하거나 비밀 키를 managed code에 다시 노출하지 마세요.

---

## 3. WS 프레임 규격

### 3.1 클라이언트 → 서버

#### `msg` — 메시지 전송(유일한 "쓰기" 동작)

공개방:
```json
{"kind":"msg","room":"global","client_msg_id":"<UUID>","text":"안녕하세요","illust_id":12345}
```

1:1 방:
```json
{"kind":"msg","to_uid":67890,"client_msg_id":"<UUID>","text":"안녕하세요","illust_id":12345}
```

필드 제약:

| 필드 | 필수 | 제약 사항 |
|---|---|---|
| `kind` | ✓ | `"msg"` |
| `to_uid` 또는 `room` | ✓ | 둘 중 하나 선택. `room`은 `"global"`만 허용하며 숫자 room id는 거부됨(ACL 참조) |
| `to_uid` 타입 | — | **엄격함**: JSON 숫자 리터럴(정수) 또는 canonical decimal 문자열(`/^[1-9][0-9]{0,18}$/`). `true` / 배열 / `" 200 "`(공백 포함) / `1.5` 등 암묵적 변환이 필요한 형태는 **허용하지 않으며**, 서버는 `Number()` coercion을 수행하지 않음 |
| `client_msg_id` | ✓ | `/^[A-Za-z0-9_-]{8,64}$/`, 클라이언트가 생성한 UUID / ULID / nanoid |
| `text` | ✓ | 1–2048 UTF-16 단위(이모지는 2단위로 계산), 끝부분 `\r\n`은 서버가 strip |
| `illust_id` | optional | 양의 정수 < 10^15, pixiv 작품 하나를 연결 |
| `reply_to` | optional | `{"uid": <long>, "client_msg_id": "<id>"}` — **같은 방** 안의 다른 메시지에 답장(인용). `uid` 검증은 `to_uid`와 동일(엄격한 숫자 / canonical 10진수 문자열), `client_msg_id`는 위 규칙과 동일. 서버는 `(uid, client_msg_id)`로 원본 메시지를 찾고 `room` 일치를 강제함: 찾을 수 없음 / 다른 방 → `err.reply_target_not_found`; 형식 오류 → `err.bad_reply_to`. 클라이언트는 **Delivered 상태이고 client_msg_id가 있는** 행에만「답장」제공 |

답장 예시:
```json
{"kind":"msg","room":"global","client_msg_id":"<UUID>","text":"동의합니다","reply_to":{"uid":12345,"client_msg_id":"<원본 메시지 UUID>"}}
```

전체 프레임 ≤ **4096 UTF-16 단위**(ASCII ≈ 4 KB / 한중일 ≈ 12 KB UTF-8). 초과 시 `err.frame_too_large`.

#### `ping` — 애플리케이션 계층 하트비트(선택 사항)

```json
{"kind":"ping"}
```

서버는 `{"kind":"pong","server_ts":...}`로 응답합니다. **평소에는 OkHttp `pingInterval`을 사용하면 되며, 이 프레임은 RFC ping 제어 프레임을 보낼 수 없는 스택을 위한 폴백입니다**. 어떤 인바운드 프레임이든(이 프레임 포함) 하트비트 타이머를 연장합니다.

### 3.2 서버 → 클라이언트

#### `hello` — 핸드셰이크 성공 후 첫 프레임

```json
{"kind":"hello","uid":12345,"display_name":"익명_12345","server_ts":1778740123456}
```

- `display_name`: 현재 표시 이름. 사용자가 별도로 설정하지 않았으면 `匿名_<uid>`(서버 기본 접두사)
- 클라이언트는 `hello`를 받아야 UI를 Connected로 전환합니다. `onOpen`은 `hello`보다 먼저 호출되므로 "연결 완료"로 취급하지 않습니다
- **닉네임 변경 후 다음 브로드캐스트 프레임부터 즉시 새 이름이 반영됩니다** — 서버가 매 `msg`마다 `display_name`을 실시간 조회하기 때문입니다(커밋 로그 R7 참조). `hello` 프레임 자체는 연결 수립 직후 전송되므로 이 영향을 받지 않습니다

#### `msg` — 메시지 브로드캐스트(본인이 보낸 메시지도 한 부 되돌아옴)

```json
{
  "kind": "msg",
  "room": "global",             // 또는 1:1 thread id(숫자 문자열)
  "uid": 12345,                 // 실제 sender uid(서버가 덮어쓰며 클라이언트 필드를 신뢰하지 않음)
  "display_name": "lisa",       // sender 현재 display_name
  "client_msg_id": "<UUID>",    // ★ 클라이언트 중복 제거 필수 필드
  "text": "안녕하세요",
  "illust_id": 12345,           // optional
  "ts": 1778740123502,
  "reply_to": {                 // optional — 답장일 때만 포함
    "uid": 12345,               //   인용된 메시지의 작성자 uid
    "client_msg_id": "<UUID>",  //   인용된 메시지의 client_msg_id(= 클라이언트 로컬 localKey, 바로 점프 가능)
    "display_name": "lisa",     //   작성자의 **현재** 표시 이름(실시간 조회, 닉네임 변경 즉시 반영)
    "text": "원본 메시지…"        //   원문 앞 200 UTF-16 단위; null = 원본 메시지가 보관 기간 만료로 정리됨
  }
}
```

**핵심**:
- **`reply_to`는 서버가 내려주는 스냅샷입니다**: 수신 측 로컬에 해당 원본 메시지가 없어도(신규 설치 / 그만큼 과거 기록을 스크롤하지 않은 경우 등) 인용 블록을 렌더링할 수 있습니다. `text:null`이면「원본 메시지를 더 이상 볼 수 없습니다」로 렌더링합니다. 인용 블록을 탭하면 → `client_msg_id`로 로컬 목록에서 원본 메시지를 찾아 이동하고, 없으면 불러온 기록에 없다는 안내를 표시합니다
- **server-issued `id`는 없습니다** — DB autoincrement id는 비동기로 할당되므로 브로드캐스트 시점에는 아직 없습니다. 클라이언트는 `client_msg_id`를 대조 앵커로 사용하고, `id`가 꼭 필요하면 `/history`를 사용합니다
- **본인이 보낸 메시지도 이 경로로 돌아옵니다** — UI는 이를 렌더링 소스로 삼아야 하며("에코 = 암묵적 ACK"), optimistic UI와 에코를 이중 렌더링하지 마세요
- **`room` 필드는 반드시 확인해야 합니다**: 단일 WS 다중 세션 환경에서 클라이언트는 `room`에 따라 해당 채팅창 버킷으로 분류합니다

#### `err` — 프로토콜 / 속도 제한 / 검증 오류

```json
{"kind":"err","code":"bad_text_length","client_msg_id":"abc-123"}
```

- 서버는 전송 후 **연결을 끊지 않으며**, **반죽음 상태(half-dead)로 들어가지도 않습니다** — 다음 프레임도 정상 흐름으로 계속 처리합니다
- **인바운드 프레임에 `client_msg_id`가 있었다면 err에서도 반드시 그대로 에코합니다**(cmid 형식 자체가 잘못된 `bad_client_msg_id`도 원문 그대로 에코). 클라이언트는 이를 이용해 optimistic UI의 "전송 중" 메시지 중 정확히 어느 메시지인지 찾아 "실패"로 표시합니다. 여러 메시지가 동시에 전송 중일 때 다른 메시지를 잘못 실패 처리하지 않게 됩니다
- 아이디어 출처: weaver `ChatServerAckMessage.SeqId`가 항상 클라이언트 원값을 복사하는 것 — "실패하더라도 어느 메시지인지 지목해야 한다"
- **선택적 `message` 필드**: 정책성 오류(현재 `global_send_disabled`)에는 바로 표시할 수 있는 안내 문구가 동반됩니다(예: `{"kind":"err","code":"global_send_disabled","client_msg_id":"abc-123","message":"公共聊天室当前已关闭发言"}`). 클라이언트 toast는 **`message`를 우선 사용하고**, 없을 때만 로컬 code→문구 폴백 매핑을 사용합니다 — **기계용 에러 코드를 사용자에게 그대로 toast하지 마세요**. `message`가 있으면 서버에서 문구를 바꿀 때 클라이언트 버전을 새로 배포하지 않아도 됩니다.

전체 err code 표:

| code | 발생 조건 | 클라이언트 권장 처리 |
|---|---|---|
| `frame_too_large` | 프레임 > 4096 UTF-16 단위 | 클라이언트에서 먼저 4096 제한을 걸어 전송 차단 |
| `bad_json` | 유효한 JSON이 아님 | 클라이언트 버그, 로그 기록 |
| `bad_envelope` | JSON이 객체가 아님 / 배열임 | 상동 |
| `unknown_kind` | `kind`가 `msg`/`ping`에 속하지 않음 | 상동 |
| `bad_text` | `text`가 문자열이 아님 | 상동 |
| `bad_text_length` | `text`가 비어 있음 / 2048 UTF-16 단위 초과 | 클라이언트에서 먼저 2048 제한 |
| `bad_illust_id` | `illust_id`가 양의 정수가 아님 / 10^15 초과 | 상동 |
| `bad_client_msg_id` | client_msg_id가 8-64자 [A-Za-z0-9_-] 규칙 불일치 | UUID v4 또는 nanoid로 교체 |
| `bad_room` | room이 `'global'`도 아니고 유효한 numeric도 아님 | 상동 |
| `bad_to_uid` | to_uid가 양의 정수가 아님 / 범위 초과 | 상동 |
| `room_required` | to_uid와 room이 모두 없음 | 상동 |
| `room_forbidden` | numeric room id를 직접 전달함(타인 1:1 도청 방지를 위해 불허) | `to_uid` 사용으로 변경 |
| `self_chat_not_allowed` | to_uid === self_uid | 자신에게 전송 불가 처리(MVP 제한) |
| `rate_limited` | 연결당 5건/5초 토큰 버킷 초과 | 1초간 전송 버튼 비활성화 |
| `global_send_disabled` | 관리자가 백오프에서 공개 채팅방 발언을 닫음(`room:"global"`만 차단, 1:1은 영향 없음) | `message` 필드 문구 toast; 기록 읽기는 계속 가능, 전송만 불가 |
| `bad_reply_to` | `reply_to`가 객체가 아님 / `uid` 또는 `client_msg_id` 형식 오류 | 클라이언트 버그, 로그 기록 |
| `reply_target_not_found` | `reply_to`가 가리키는 메시지가 없거나 대상 방에 없음(다른 방 인용은 다른 방 존재 여부를 유출하지 않기 위해 모두 없음으로 처리) | `message` 포함(「원본 메시지가 존재하지 않아 답장할 수 없습니다」); 해당 행 Failed 표시 + toast. 보통 30일 보관 기간이 지난 로컬 캐시 메시지에 답장할 때 발생 |

#### `pong` — 클라이언트 애플리케이션 계층 `ping`에 대한 응답

```json
{"kind":"pong","server_ts":1778740123502}
```

---

## 4. 멱등성 / 클라이언트의 필수 중복 제거

이 프로토콜에서 **가장 실수하기 쉬운 부분**이므로 별도 절로 분리하여 강조합니다.

### 4.1 서버 측 중복 제거

서버 `chat_messages` 테이블에는 다음 인덱스가 있습니다:
```sql
CREATE UNIQUE INDEX idx_chat_msg_idempotency
  ON chat_messages (uid, client_msg_id)
  WHERE client_msg_id IS NOT NULL;
```

`enqueueMessage`는 `INSERT OR IGNORE`를 수행하므로 동일한 `(uid, client_msg_id)`가 두 번째로 DB에 들어오면 조용히 버려집니다. 즉 **DB 저장은 멱등**합니다.

### 4.2 하지만 브로드캐스트는 멱등하지 않습니다!

`broker.publish` / `router.deliverToUid`는 DB 쓰기 전에 **동기적으로 즉시 fan-out**합니다. 따라서:

```
클라이언트가 msg A(client_msg_id=X) 전송       ─→ server가 즉시 [sender, peer]에게 deliver
   ↓ 네트워크 지터 / 클라이언트 재시도
클라이언트가 동일한 msg A(client_msg_id=X) 재전송 ─→ server가 또 한 번 [sender, peer]에게 deliver
                                                  ↓ DB flush
                                                  ↓ 두 번째 INSERT는 INDEX에 걸려 무시됨, DB에는 1행만 존재
하지만 sender와 peer는 각각 동일한 client_msg_id의 msg 프레임을 2개 수신함
```

**결론: 클라이언트는 반드시 `client_msg_id` 기준으로 UI / 로컬 store 계층에서 중복 제거 렌더링을 해야 합니다.**

### 4.3 클라이언트 구현 방법

`RoomChatMessageStore`에 쓸 때(WS 브로드캐스트든 /history든 무관):

```kotlin
// client_msg_id를 로컬 고유 key로 사용(없으면 server id 사용)
val localKey = entity.clientMsgId ?: "server:${entity.id}"

dao.upsertByKey(localKey, entity)  // INSERT가 아닌 UPSERT
```

전송 측:

```kotlin
fun sendMsg(text: String, toUid: Long?) {
    val clientMsgId = UUID.randomUUID().toString()
    // 1) 즉시 optimistic UI(state=Sending)
    upsertLocal(ChatMessageEntity(
        clientMsgId = clientMsgId,
        uid = selfUid, text = text, ts = now,
        state = Sending, ...
    ))
    // 2) WS 프레임 전송
    ws.send(buildMsgFrame(clientMsgId, text, toUid))
    // 3) 네트워크 오류 시 재시도 — 동일한 clientMsgId 사용
}

// WS 브로드캐스트 msg 프레임 수신 시
fun onIncomingMsg(frame: ChatFrame.Msg) {
    upsertLocal(ChatMessageEntity(
        clientMsgId = frame.clientMsgId,  // step 1과 동일 → UPSERT 발동, state를 Delivered로 변경
        ...
    ))
}
```

UPSERT가 client_msg_id 기본 키(또는 고유 인덱스)를 타므로, 중복 브로드캐스트가 와도 기존 행을 덮어쓸 뿐 UI에 두 줄이 생기지 않습니다.

### 4.4 client_msg_id 생성 권장안

| 옵션 | 길이 | 장점 |
|---|---|---|
| UUID v4 (`UUID.randomUUID().toString()`) | 36 | Java 내장, 의존성 없음 |
| ULID | 26 | 시간순 정렬에 유리(단일 기기 내 단조 증가 가능) |
| nanoid (`NanoId.generate()`) | 21 | 가장 짧음 |

어느 것을 써도 무방하며, 서버는 8–64자의 `[A-Za-z0-9_-]`만 확인합니다(UUID의 `-`도 유효하므로 그대로 전달).

---

## 5. ACL & 라우팅 규칙

서버의 `resolveTarget(env, selfUid)`(`chat/ws.js`에 위치):

| 클라이언트 입력 | 서버 동작 |
|---|---|
| `room: "global"` | mode=global, `deliverToAll`(모든 온라인 사용자) |
| `to_uid: X` (X ≠ self) | mode=dm, room = `pairRoomId(self, X)`, `deliverToUid(self) + deliverToUid(X)`. **상대방(peer)이 오프라인이어도 정상적으로 enqueue되며, 상대방이 다음에 /history로 보충** |
| `to_uid: self` | `err.code = "self_chat_not_allowed"` |
| `room: "<숫자>"` (1:1 thread id) | `err.code = "room_forbidden"` — to_uid 경로 강제, §5.1 참조 |
| 둘 다 미전달 | `err.code = "room_required"` |

### 5.1 숫자 room id로 sub/send를 금지하는 이유

`pairRoomId(a, b)`는 weaver `ReverseXOR(a, b)`로 파생됩니다:

```
threadId = ReverseXOR(min(a,b), max(a,b))
         = uint64 decimal string, 예: "1315111791659470611"
```

ReverseXOR는 **단방향 함수**입니다 — threadId로부터 (a, b)가 어떤 두 uid인지 역추적할 수 없습니다.
따라서 `sub room: "1315111791659470611"`을 허용하면 서버는 sender가
이 1:1 방의 합법적인 멤버인지 검증할 방법이 없습니다. **누구든 (임의의 A, 임의의 B)의 thread id를 추측하면
도청할 수 있게 됩니다**.

`to_uid` 경로를 강제하면 이 문제를 우회할 수 있습니다: 서버가 `pairRoomId(authed_self_uid, env.to_uid)`로
room을 파생하므로 sender는 항상 (self, X) 중 self가 되어 ACL이 자연스럽게 성립합니다.

⚠️ **HTTP `/chat/history?room=<numeric>`에는 현재 이 ACL이 없습니다** — 누구든 두 uid를 알면
그들의 1:1 기록을 조회할 수 있습니다. MVP의 알려진 누락 사항이며 §10을 참조하세요.

---

## 6. 하트비트 및 활성 유지

```
핸드셰이크 성공 → lastInboundTs := now, 30초 interval 시작(최초 +30초에 트리거, t=0 아님)

매 interval 트리거마다(t=30s, 60s, ...):
  if (now - lastInboundTs > 60s) → raw.terminate() 강제 종료, 클라이언트는 onClose(1006) 수신
  else → server가 능동적으로 RFC ping 전송

*임의의* 인바운드 수신 시(RFC pong / msg / ping 프레임 / 임의의 text frame):
  lastInboundTs := now
```

의미:
- **클라이언트가 채팅을 주고받는 동안은 자동으로 수명이 연장됩니다** — 클라이언트가 별도 하트비트를 보낼 필요가 없습니다
- **유휴 연결은 RFC ping/pong으로 자동 유지됩니다** — OkHttp ws 라이브러리가 자동으로 pong 응답을 보내면 됩니다

### 6.1 OkHttp 권장 설정

```kotlin
val ws: OkHttpClient = OkHttpClient.Builder()
    .connectTimeout(10, TimeUnit.SECONDS)
    .readTimeout(0, TimeUnit.MILLISECONDS)    // WS는 타임아웃하지 않고 ping으로 활성 탐지
    .writeTimeout(10, TimeUnit.SECONDS)
    .pingInterval(30, TimeUnit.SECONDS)        // 서버와 동일하게 30초, 어느 한쪽 NAT가 먼저 idle이 되면 다른 쪽의 ping이 깨움
    .retryOnConnectionFailure(true)
    .build()
```

### 6.2 피해야 할 방식

- ❌ 애플리케이션 계층 `{kind:"ping"}`을 하트비트로 사용 — OkHttp가 이미 RFC ping을 수행합니다
- ❌ `readTimeout`으로 연결 단절 감지 — WS 장시간 연결은 유휴 시 데이터가 없는 것이 정상이므로 설정하면 오탐 종료됩니다
- ❌ "트래픽이 없으면 끊어야 한다"고 생각하는 것 — RFC ping은 제어 프레임으로 오가므로 겉으로 보이지 않을 뿐입니다

---

## 7. 재연결 전략

서버에는 "네가 돌아오기를 기다린다"는 시맨틱이 없으므로 재연결 후에는:
1. **단절 기간에 놓친 메시지를 재전송하지 않습니다** — `/chat/history?room=...&before=<마지막으로 본 id>`로 능동 보충합니다
2. **전송되지 않은 로컬 메시지**를 reconnect 후 자동으로 flush하지 마세요 — 사용자는 이미 "전송 중" 상태를 보았으므로 재전송 시 중복처럼 보일 수 있습니다. **`client_msg_id` 기반으로 재전송하는 것은 안전(서버 멱등)하지만, UX 관점에서는 사용자가 확인 후 재전송하도록 하는 것을 권장합니다**

### 7.1 백오프 표

| N번째 재연결 | 기본 대기 | 실제(±20% jitter) |
|---|---|---|
| 1 | 1s | 0.8–1.2s |
| 2 | 2s | 1.6–2.4s |
| 3 | 4s | 3.2–4.8s |
| 4 | 8s | 6.4–9.6s |
| 5+ | 16–30s | jitter ±20% |

`hello` 프레임 수신 → 성공으로 간주 → 백오프 카운트 초기화.

### 7.2 즉시 재시도 시나리오

- `NetworkMonitor`가 OFFLINE → ONLINE 보고: 백오프 초기화 후 즉시 재연결
- 앱이 백그라운드에서 포그라운드로 복귀 + state=Disconnected: 즉시 재연결
- `503 shutting_down` 수신: 고정 5–10초 대기 후 첫 재연결

### 7.3 에러 처리 매트릭스

| 시나리오 | 클라이언트 |
|---|---|
| 핸드셰이크 401 `bad_uid` | UID 미초기화(미로그인), 1회 재시도 후 `FatalAuth` |
| 핸드셰이크 401 `bad_ts` / `bad_sig` | 클라이언트 버그 또는 키 설정 오류, `FatalAuth` |
| 핸드셰이크 401 `ts_skew` | 사용자 기기 시계 오차, UI에서 시간 동기화 안내 |
| 핸드셰이크 429 | Retry-After 헤더에 따라 백오프, 없으면 지수 백오프 |
| 핸드셰이크 503 | 5–10초 후 첫 재연결 |
| `err.frame_too_large` / `bad_*` 수신 | 클라이언트 버그, 로그 기록, UI에 "메시지 전송 실패" 안내 |
| `err.rate_limited` 수신 | 1초간 전송 버튼 비활성화 |
| `onClose(1000, ...)` | 직접 닫은 것이므로 **재연결 안 함** |
| `onClose(1006, "")` | server terminate 또는 TCP 예외 — **재연결 플로우 진행** |
| `onClose(1008, "replaced")` | 동일 uid 중복 로그인 밀어내기(§1.1 참조) — **즉시 재연결하지 않고**, UI 안내 후 사용자 조작 대기 |
| `onFailure(IOException)` | `ReconnectStrategy` 따름 |

---

## 8. HTTP 연동

### 8.1 `GET /api/v1/chat/history?room=<id>&limit=50&before=<id>`

대화 기록을 조회합니다.

Response:
```json
{
  "room": "global",
  "limit": 50,
  "items": [
    {
      "id": 1,                          // server autoincrement, 기록 조회에는 포함됨
      "uid": 12345,
      "client_msg_id": "<UUID>|null",   // 서버가 직접 삽입한 메시지는 token이 없음
      "display_name": "lisa",
      "text": "...",
      "illust_id": 123,                 // optional
      "ts": 1778740123456,
      "reply_to": {                     // optional — 답장 메시지에만 포함; 형태는 WS msg 프레임과 동일
        "uid": 12345,
        "client_msg_id": "<UUID>",
        "display_name": "lisa",         // 작성자의 현재 표시 이름
        "text": "원본 메시지…"            // ≤200 단위; null = 원본 메시지가 정리됨
      }
    }
  ]
}
```

- `items`는 **ts 오름차순**(과거→최신) 정렬입니다
- `reply_to`는 서버가 조회 시점에 `(uid, client_msg_id)`로 셀프 조인하여 채웁니다(쓰기 시점의 스냅샷이 아님). 따라서 인용된 작성자가 닉네임을 바꾸면 즉시 반영되며, 원본 메시지가 보관 기간 만료로 정리되면 `text`는 `null`이 되고 `display_name`은 여전히 uid 기준으로 파생됩니다. 인용이 없는 메시지는 이 키를 **생략**합니다(`null`을 보내지 않음)
- 다음 페이지 cursor: `before = items[0].id`
- 빈 배열 = 최상단 도달
- `limit` 기본값 50, 상한 200
- ⚠️ 1:1 기록(`room=<numeric>`)은 **현재 ACL이 없음**, §10 참조

> `ChatHistorySource` / `MessagePage` 연동: items를 `MessagePage.items`에 그대로 매핑하고,
> `items[0].id`를 다음 페이지 cursor로 사용합니다.

### 8.2 `POST /api/v1/chat/profile` — 닉네임 변경

Body:
```json
{"uid":12345,"ts":1778740123456,"display_name":"새 이름"}
```
Header: `X-Shaft-Sign: HMAC(secret, "${uid}|${ts}") hex`

제약:
- `display_name` 1–32 UTF-16 단위 / UTF-8 바이트 ≤ 96
- ASCII 제어 문자(`\x00-\x1f` / `\x7f`) 금지
- 서버가 앞뒤 공백 trim 후 검증

Response: `{"ok":true,"display_name":"새 이름"}`

에러 코드: `bad_display_name_length` / `bad_display_name_chars` / `bad_display_name_bytes` /
`bad_uid` / `bad_ts` / `ts_skew` / `bad_sig`

**변경 즉시 반영**: 서버가 클로저 캐시 대신 매 `msg`마다 `display_name`을 실시간 조회합니다.
다음에 보내는 메시지부터 본인의 에코 + 타인이 받는 브로드캐스트 + /history의 LEFT JOIN까지
모두 새 이름으로 나오므로 재연결할 필요가 없습니다. `hello` 프레임은 변하지 않습니다(연결 수립 시 한 번만 전송되므로).

### 8.3 `GET /api/v1/chat/profile?uid=<long>`

임의 uid의 현재 표시 이름을 조회합니다. 기록 재생 시 낯선 uid의 이름을 보충할 때 사용합니다.

Response: `{"uid":12345,"display_name":"..."}`

### 8.4 `GET /api/v1/chat/stats`

```json
{
  "room": "global",
  "online": 142,              // 고유 uid 온라인 수
  "total_connections": 145,   // 물리적 WS 연결 수(multi-device 시 ≥ online)
  "total_messages": 893       // global 방 chat_messages 총 행 수
}
```

---

## 9. 클라이언트 아키텍처 매핑

### 9.1 전체 매핑

| 서버 계약 | 대응 클라이언트 계층 |
|---|---|
| 핸드셰이크 sig 검증 실패 | `WebSocketAuthProvider`가 `AuthFailedException` throw, 상위 `FailureContext = AUTH_FATAL`, 재연결 중단 |
| `hello` 프레임 | `WebSocketState.Connected(displayName)` 전환 트리거 조건 |
| `msg` 프레임 브로드캐스트 | `ChatMessageStream.messages: Flow<ChatMessage>` 디코딩 후 emit |
| `err` 프레임 | `WebSocketEvent.ProtocolError(code)`, UI에서 toast 여부 결정 |
| RFC pong | `RobustWebSocketClient` 내부 처리, 상위로 전파하지 않음 |
| `GET /chat/history` | `ChatHistorySource.load(cursor) → MessagePage` |
| `POST /chat/profile` | 독립 use case 또는 VM 함수 |
| `GET /chat/stats` | Debug 드로어, 메인 파이프라인은 의존하지 않음 |

### 9.2 핵심 중복 제거 계약

**`ChatMessageEntity` 기본 키 = `client_msg_id`**(없으면 `"server:${serverId}"`로 폴백).
모든 쓰기(WS 브로드캐스트 / /history 조회)는 UPSERT를 사용합니다.

```kotlin
@Entity(primaryKeys = ["local_key"])
data class ChatMessageEntity(
    @ColumnInfo(name="local_key") val localKey: String,  // client_msg_id 또는 "server:$id"
    @ColumnInfo(name="server_id") val serverId: Long?,   // /history 응답에는 있고, WS 브로드캐스트에는 없음
    @ColumnInfo(name="client_msg_id") val clientMsgId: String?,
    val uid: Long,
    val room: String,
    val displayName: String,
    val text: String,
    val illustId: Long?,
    val ts: Long,
    val state: SendState,  // Sending | Delivered | Failed
)

// 인바운드 msg 프레임 수신 시
fun onIncomingMsg(frame: ChatFrame.Msg) {
    val localKey = frame.clientMsgId
    dao.upsert(ChatMessageEntity(
        localKey   = localKey,
        serverId   = null,             // WS 브로드캐스트에는 포함되지 않음
        clientMsgId = frame.clientMsgId,
        uid = frame.uid, room = frame.room,
        displayName = frame.displayName, text = frame.text,
        illustId = frame.illustId, ts = frame.ts,
        state = SendState.Delivered,
    ))
}
```

UPSERT의 장점:
- 클라이언트가 optimistic으로 `(localKey=X, state=Sending)` 행을 씀
- WS 에코가 도착하면 동일한 localKey로 UPSERT 덮어쓰기, state가 Delivered로 전환
- 서버가 브로드캐스트를 재전송해도(네트워크 지터) 동일한 localKey로 다시 UPSERT되며 내용이 같아 UI가 흔들리지 않음

### 9.3 독립 OkHttp 인스턴스

채팅에는 별도의 OkHttp 인스턴스를 사용하며 events용 인스턴스를 재사용하지 **않습니다**:
```kotlin
val chatWs: OkHttpClient = OkHttpClient.Builder()
    .readTimeout(0, TimeUnit.MILLISECONDS)
    .pingInterval(30, TimeUnit.SECONDS)
    .build()
```
- `readTimeout=0` — WS는 read timeout으로 활성 상태를 판별하지 않음
- `pingInterval=30s` — 서버 하트비트 주기와 일치

---

## 10. 알려진 제한 사항 & 로드맵

| 항목 | 현재 상태 | 해결 방향 |
|---|---|---|
| **1:1 /history ACL 부재** | 두 uid를 아는 누구나 개인 대화 기록 조회 가능 | `?with_uid=X` 추가 후 HMAC sig 검증, 서버가 room 파생 — TODO |
| 브로드캐스트 프레임에 server-issued message id 없음 | client_msg_id만 존재; 클라이언트가 `id`를 얻으려면 /history 필요 | 동기 INSERT로 변경 후 lastInsertRowid를 얻어 publish, 지연 +1ms |
| ~~닉네임 변경 시 reconnect 해야 반영됨~~ | ✅ **수정됨(R7)**: 매 브로드캐스트마다 display_name 실시간 조회, 변경 즉시 반영 | — |
| 단일 fork event loop가 5k+ 전체 브로드캐스트 시 포화 | `deliverToAll` O(N) | uWebSockets.js 또는 cluster + Redis pub/sub |
| in-memory router 다중 서버 미지원 | 단일 서버 배포 | broker.js 한 파일만 Redis 구현으로 교체 |
| 평문 ws:// | events의 cleartext 설정 재사용 | Caddy + LE로 wss 적용(NAT 환경도 DNS-01로 인증서 발급 가능) |
| "읽음" 시맨틱 없음 | / | 클라이언트 로컬에 last_read_ts 저장, 서버 미관여 |
| 전송 취소/수정 없음 | / | WS `del`/`edit` 프레임 + DB delete/update 추가 |
| "쌍방 동의 후 1:1 시작" 없음 | 임의의 uid가 아무 상대에게나 일방적으로 1:1 전송 가능 | chat_request 플로우 추가(weaver와 유사) |
| 동일 uid 다중 기기 | router 지원(모든 연결에 broadcast) | UX상 "다른 기기에서 로그인됨" 안내 필요 |
| 간헐적 브로드캐스트 중복 → 클라이언트는 client_msg_id 기준 중복 제거 필수 | 연결 간 retry 시 발생 | 서버에 per-uid 60s TTL Set 엄격 중복 제거 추가(트래픽 대비 비용/효율 검토) |

---

## 11. 디버깅

### 11.1 서버 실시간 관측

SSH alias `shaft-v2`:

```bash
# 동시 접속자 수 / 총 메시지 수
curl http://<host>:8080/api/v1/chat/stats

# 특정 uid의 현재 표시 이름 확인
curl 'http://<host>:8080/api/v1/chat/profile?uid=12345'

# 최근 5개 메시지 조회(수신 확인)
curl 'http://<host>:8080/api/v1/chat/history?limit=5'

# /admin 콘솔 채팅 탭
open 'http://<host>:8080/admin#chat'  # basic auth

# 서버 chat 로그
ssh shaft-v2 'pm2 logs shaft-api-v2 --lines 200 | grep chat'
```

서버 INFO / WARN 키워드:
- `chat ws open` + `uid` + `online`(현재 고유 uid 온라인 수)
- `chat ws close`
- `chat ws evicted — exceeded per-uid conn cap`(중복 로그인 밀어내기 발동)
- `chat ws heartbeat lost — terminating`(60초간 인바운드 없음)
- `chat ws backpressure exceeded — terminating`(buffered > 256KB)
- `chat batch insert failed`(거의 발생하지 않아야 함)
- `router deliver to uid failed`(단일 구독자 예외 발생, fan-out은 정상 지속)
- `router evict onEvict threw`(밀어내기 콜백 자체에서 예외 발생, 매우 드묾)

### 11.2 Android 측

```bash
adb logcat -s ChatWS:V WebSocket:V ChatStream:V
```

OkHttp의 WS 핸드셰이크 HTTP 왕복은 `HttpLoggingInterceptor`를 거치지 않지만(업그레이드 후 소켓 제어권 인수),
**실패한 핸드셰이크(401/429)는 일반 HTTP 경로를 타므로** interceptor에서 body를 볼 수 있습니다 — 인증 디버깅 시
특히 유용합니다.

### 11.3 로컬 서버 구동 자체 테스트

```bash
cd shaft-api-v2
EVENTS_HMAC_SECRET=$(cat /etc/shaft-api-v2/events-hmac-secret) \
PORT=8080 HOST=127.0.0.1 NODE_ENV=production npm start
```

실기기/에뮬레이터의 `SHAFT_EVENTS_BASE_URL`을 `http://<PC 로컬 IP>:8080/`으로 변경하고,
Android 에뮬레이터는 `http://10.0.2.2:8080/`을 사용합니다.

---

## 12. 구현 체크리스트

구현 시 이 표를 항목별로 확인하세요:

- [ ] `ShaftHmac.kt`를 공용 유틸리티로 분리하고 `EventReporter.hmacSha256Hex`가 이를 사용하도록 변경
- [ ] `ShaftHmacAuthProvider`가 `WebSocketAuthProvider`를 구현하여 `uid|ts` 서명(peer 없음)
- [ ] OkHttp 별도 인스턴스: `pingInterval=30s` + `readTimeout=0`
- [ ] `RobustWebSocketClient`가 `hello`를 수신해야 Connected로 전환(`onOpen`만으로는 미전환)
- [ ] `IncomingMessage` 디코딩 계층이 `hello`/`msg`/`err`/`pong` 4종을 모두 커버
- [ ] **`ChatMessageEntity.localKey = clientMsgId ?? "server:$serverId"`, 모든 쓰기는 UPSERT 사용**(중복 제거)
- [ ] 전송 측에서 optimistic으로 로컬에 `state=Sending` 기록, WS 에코 UPSERT로 `Delivered`로 변경
- [ ] 클라이언트에서 먼저 `text.length ≤ 2048` 제한, 서버 `err`를 기다렸다가 알지 않도록 처리
- [ ] 클라이언트에서 UUID v4 / nanoid로 client_msg_id 생성
- [ ] `err.rate_limited` 수신 시 UI에서 1초간 입력창 비활성화
- [ ] `err.frame_too_large` / `bad_*` 수신 시 **우선** `err.client_msg_id`로 로컬 행을 찾아 Failed 표시; cmid가 없을 때만(초대형 프레임 / bad_json / bad_envelope 등 프레임 수준 오류) "가장 최근 1건" 휴리스틱으로 폴백
- [ ] 본인이 보낸 메시지는 "에코 경로"로 렌더링, **이중 렌더링 금지**
- [ ] 위로 스크롤하여 더 불러오기: `before=items[0].id`, 빈 응답 → 최상단 도달
- [ ] 앱이 채팅 페이지에 진입할 때 `start()`, **앱 전체를 종료할 때만** `stop()`(그렇지 않으면 새 메시지 알림을 받을 수 없음)
- [ ] `uid`가 비어 있을 때(미로그인 / RefreshTokenManager 미준비) 크래시 대신 retry
- [ ] `NetworkMonitor`가 ONLINE 전환 시 백오프 초기화 후 즉시 재연결
- [ ] 401 계열 실패 수신 시 `FatalAuth` 전달, UI 안내(`bad_sig` 설정 오류 / `ts_skew` 시계 오차)
- [ ] 앱 전체 생명주기당 단일 WS 사용, 1:1 진입 시 연결 / 이탈 시 연결 해제 **금지** — sub/unsub 모델은 폐기됨
- [ ] 클라이언트가 `to_uid`를 보낼 때 **엄격하게 `Long`**(JSON 숫자) 또는 `Long.toString()`(canonical decimal) 사용; 직렬화기가 boxed Long을 객체로 만들거나 문자열에 공백을 넣지 않도록 주의(서버가 `bad_to_uid`로 거부함)
- [ ] `onClose(1008, "replaced")` 수신 시 **재연결 백오프 표를 타지 않음** — UI에 "다른 기기에서 계정에 로그인됨"을 명시적으로 알리고 사용자가 다시 전환할지 결정하도록 함
- [ ] 답장: `state=Delivered && clientMsgId != null`인 행에만「답장」제공; 전송 프레임에 `reply_to:{uid,client_msg_id}` 포함; optimistic 행은 로컬 원본 메시지 내용으로 인용 블록을 먼저 그리고 에코 도착 시 서버 스냅샷으로 덮어씀; `reply_target_not_found`는 일반 err처럼 Failed 표시

---

## 부록: events.batch 서브시스템과의 프로토콜 비교

| 항목 | events.batch | chat ws |
|---|---|---|
| 전송 방식 | HTTP POST batch | WebSocket text frame |
| 인증 HMAC 봉투 | `HMAC(rawBody)`를 header로 전달 | `HMAC("uid\|ts")`를 query로 전달 |
| 신원 식별 | `client_id`(64 hex 익명) | `uid`(pixiv Long) |
| 속도 제한 | 30/min/client + 1000/min/IP | 5/5s/conn + 200/min upgrade/IP |
| 저장소 | shaft-events.db(90일) | shaft-chat.db(30일) |
| 실시간성 | 60s batch flush | 실시간 브로드캐스트 + 200ms 배치 DB 저장 |
| 실패 시맨틱 | 로컬 디스크 저장 후 용량 한도까지 재시도 | 재연결; 누락된 중간 메시지는 /history로 보충 |
| 신원 관계 | 완전히 독립된 두 체계 | 동일 사용자의 두 가지 id, JOIN하지 않음 |
