# Firebase Analytics(GA4) 이벤트 추적(Tracking) 설계

코드 진입점: `app/src/main/java/ceui/pixiv/analytics/` (`Analytics` 서비스, `ScreenTracker`, `AnalyticsClassifiers`).
**이벤트 추가, 파라미터 추가, 값 변경 시 먼저 이 문서를 수정한 뒤 코드를 수정하세요.** 네이밍 제약은 `AnalyticsContractTest`가 강제합니다.

---

## 1. 변경 이유

개편 전 GA4에는 SDK 자동 이벤트(`screen_view` / `user_engagement` / `session_start` / `first_open` /
`app_remove` / `app_exception` / `os_update`)만 존재하여 어떠한 프로덕트 질문에도 답할 수 없었습니다:

- `screen_view`가 Activity 클래스명만 인식함. 백여 개가 넘는 `TemplateActivity` 라우트가 `TemplateActivity` 한 줄에 뭉쳐 있었고,
  홈 화면 다섯 개 탭이 모두 `MainActivity`여서 리포트 1위 「화면」이 실제로는 수십 개의 서로 다른 페이지였습니다.
- 커스텀 이벤트가 전혀 없음. 북마크, 팔로우, 다운로드, 검색, 로그인 같은 핵심 행동을 사용자가 쓰는지, 어떤 진입점에서 오는지,
  실패율이 얼마인지 전혀 볼 수 없었습니다.

## 2. 세 가지 추적 경로의 역할 분담

| | 무엇에 답하는가 | 콘텐츠 ID / 사용자 입력 포함 여부 | 전송 대상 |
|---|---|---|---|
| **GA4(본 문서)** | 기능 사용 여부, 진입 경로, 전환 이탈 단계, 실패 분포 | **미포함** | Google |
| `EventReporter` | 커뮤니티 인기 랭킹용 원본 데이터 | 작품 ID 포함 | 자체 서버 |
| `Nana7miSearchTelemetry` | 서버 대리 검색의 요청별 추적 | 검색어 포함 | 자체 서버 |

집계 기준은 뒤의 두 시스템과 맞춥니다:

- 북마크 / 팔로우는 `EventReporter`와 마찬가지로 **서버 확인 이후**에만 기록하며(`PixivActionQueue.report()`),
  사용자의 연타, 새 클릭에 의한 덮어쓰기, 최종 실패 후 롤백된 건은 제외합니다.
- 실패 원인은 Nana7mi 텔레메트리와 **동일한 용어 체계**를 사용하여(§5 `reason` 참조) 양쪽 리포트를 직접 대조할 수 있습니다.
- Nana7mi와 마찬가지로 Hilt `@Singleton` + `ServicesProvider`를 사용하며, Java에서는
  `ServiceProviderKt.appServices(ctx).getAnalytics()`, Kotlin에서는 `ctx.appServices().analytics`로 접근합니다.

## 3. 개인정보 보호 원칙

1. **식별자 미전송**: `setUserId`를 호출하지 않으며, pixiv uid 및 작품 / 소설 / 사용자 ID를 포함하지 않습니다. GA4의
   `app_instance_id`와 콘텐츠 ID가 결합되면 특정 개인의 전체 열람 기록을 재구성할 수 있기 때문입니다.
2. **사용자 입력 미전송**: 검색어, 댓글, 태그 원문은 일절 파라미터에 넣지 않으며, 「몇 개의 단어를 검색했는가」 같은 형태만 기록합니다.
3. **개별 콘텐츠 등급 미전송**: 작품의 R-18 / AI 마크는 파라미터에 포함하지 않습니다.
   페이지 단위의 내비게이션 구조는 이에 해당하지 않으므로 홈 R-18 탭의 페이지명은 `home_r18`(프로덕트 진입점으로서 다른 탭과
   동등하게 취급)이지만, 「이 작품이 R-18이다」라는 신호는 절대 남기지 않습니다.
4. 사용자가 「실험실 설정」에서 Firebase를 끄면 아무것도 전송하지 않습니다(SDK 측 `setAnalyticsCollectionEnabled(false)`,
   `Analytics.isEnabled()`에서도 조기 단락 처리).

## 4. 화면 조회 (screen_view)

manifest에서 SDK의 자동 보고를 비활성화(`google_analytics_automatic_screen_reporting_enabled=false`)하고,
`ScreenTracker`(`ActivityLifecycleCallbacks`)가 수동으로 보고합니다:

| 파라미터 | 값 |
|---|---|
| `screen_name` | 논리적 페이지명, snake_case |
| `screen_class` | 여전히 Activity 클래스명 —— 개편 전 과거 데이터와 동일 기준을 유지해 클래스명 기준 리포트의 연속성 보장 |
| `surface` | 현재 페이지로 들어오기 직전의 탐색 페이지(아래 참조), 첫 화면에서는 없음 |

**페이지명 출처**

| 페이지 | `screen_name` |
|---|---|
| `TemplateActivity` | 라우트 상수명 소문자: `TemplateRoute.NOVEL_READER` → `novel_reader`. **따라서 상수명은 추적 계약(contract)이며**, 이름을 바꾸면 해당 페이지의 과거 이력이 단절됨 |
| `MainActivity` | 현재 탭 기준: `home_recommend` / `home_discover` / `home_following` / `home_r18` / `home_me`; 탭 전환 시에도 1회 기록 |
| `VActivity` | `illust_detail` |
| `ImageDetailActivity` | `image_viewer` |
| `SearchActivity` | `search_results` |
| `UActivity` / `UserActivityV3` | `user_profile` (구/신버전은 `screen_class`로 구분) |
| `RankActivity` | `ranking` |
| `OutWakeActivity` | `deep_link` (외부 링크 / 알림 / 브라우저 로그인 콜백의 중계 페이지) |
| `OutReversActivity` | `share_receiver` |
| 그 외 Activity | 클래스명에서 `Activity` 접미사를 제거하고 snake_case로 변환: `AppLockActivity` → `app_lock` |

트리거 시점은 기존 SDK 동작과 일치시킵니다. 다른 Activity로 이동할 때(뒤로가기 포함) 1회 기록하며, 화면을 껐다 켜는 것과 같이 「페이지 전환이 없는」
resume에서는 기록하지 않습니다. 매 `screen_view`마다 Crashlytics 커스텀 키 `screen`도 현재 페이지명으로 함께 설정합니다.

**surface (진입 경로 귀속)**

`surface` = 사용자를 현재 페이지로 이끈 **탐색 페이지**의 `screen_name`입니다. 콘텐츠를 소비하는 페이지(상세, 원본 뷰어, 리더,
댓글, 좋아요 목록, 작가 프로필, AI 업스케일 / 누끼 미리보기, 신고 등, 전체 목록은 `ScreenTracker.CONTENT_SCREENS` 참조)는
탐색 페이지로 보지 않으며, 해당 페이지의 `surface`는 **열리는 그 순간**에 결정되고 그 페이지로 돌아올 때 복원됩니다. 따라서 상세에서 북마크를 누르거나 리더에서 다운로드를 눌러도
함께 전송되는 `surface`는 사용자를 처음 데려온 목록 페이지가 됩니다. 추천 피드 → 상세 → 작가 홈 → 상세로 돌아와 북마크해도 진입 경로는 여전히 추천 피드입니다.
「어떤 진입점이 북마크를 만들어냈는가」를 바로 `surface`로 분류할 수 있습니다.

`screen_view`를 제외한 모든 이벤트에는 자동으로 `surface`가 포함됩니다. 북마크 / 팔로우는 비동기로 확인되므로 `surface`와 `method`를
**클릭한 그 순간**에 액션 큐의 payload(`AnalyticsOrigin`)에 기록하고, 확인 시점에 그대로 꺼내 보냅니다. 사용자가 누르자마자
페이지를 이동하거나 프로세스가 종료된 후 다음 실행 시 확인되더라도 귀속이 틀어지지 않습니다. 구버전에서 큐에 들어간 액션에는 이 필드가 없으므로 포함하지 않습니다.

## 5. 이벤트 사전

| 이벤트 | 기록 시점 | 파라미터 |
|---|---|---|
| `illust_view` | 일러스트 상세에서 한 작품으로 넘겼을 때 | `content_type`, `nav` |
| `bookmark` | 북마크 / 북마크 해제 **서버 확인 완료** | `content_type`, `action`, `visibility`(add일 때만), `method` |
| `follow` | 팔로우 / 언팔로우 **서버 확인 완료**(공개↔비공개 전환은 미기록) | `action`, `visibility`(add일 때만), `method` |
| `action_fail` | 북마크 / 팔로우 재시도를 모두 소진한 최종 실패 및 UI 롤백(새 클릭에 덮어쓰인 건 제외; 프로세스당 최대 30건) | `action_type`, `reason` |
| `download` | 다운로드 **큐 등록**(결과 대기 안 함) | `content_type`, `method`, `item_count` |
| `download_fail` | 일러스트 단일 페이지 / 소설 단일 편 다운로드 실패(프로세스당 최대 30건) | `content_type`, `reason` |
| `search` | 검색 1회 실행(GA4 권장 이벤트명, 단 `search_term`은 **미포함**) | `search_type`, `query_kind`, `trigger`, `term_count` |
| `login_begin` | 사용자가 실제로 로그인 시작(브라우저 열기 / 토큰 제출 / 가져오기) | `method` |
| `login` | 로그인 성공(GA4 권장 이벤트명) | `method` |
| `login_fail` | 로그인 실패 | `method`, `reason` |
| `logout` | 로그아웃(세션 만료로 튕긴 경우 프로세스당 1회만 기록) | `reason` |
| `load_error` | 목록 로딩 실패, 오류 문구가 사용자에게 노출됨(동일 예외는 1회만 기록, 프로세스당 최대 50건) | `reason` |

모든 이벤트에는 `surface`가 추가로 포함됩니다(§4 참조).

**파라미터 값**

| 파라미터 | 값 |
|---|---|
| `content_type` | `illust` / `manga` / `ugoira` / `novel` / `mixed`(일괄 큐 등록, 타입 혼합). `download_fail`의 일러스트 파이프라인에서는 작품 타입을 알 수 없으므로 만화 / 우고이라도 `illust`로 기록 |
| `nav` | `open`(목록에서 눌러 들어온 첫 번째 작품) / `swipe`(상세 화면에서 좌우 스와이프로 넘긴 작품). 두 값의 비율 = 상세 페이지 연속 탐색 깊이 |
| `action` | `add` / `remove` |
| `visibility` | `public` / `private` |
| `method` (bookmark) | `single` / `with_tags` / `bulk` |
| `method` (follow) | `manual` / `auto_after_bookmark` |
| `method` (download) | `direct`(단일 작품 / 단일 소설) / `bulk`(다중 선택, 작가 전체 작품, 북마크함; 소설 다중 선택 포함) / `series`(소설 시리즈 전체) / `auto_after_bookmark`(소설 북마크 후 자동 다운로드; 일러스트 자동 다운로드는 같은 진입점을 타므로 `direct`로 기록) |
| `method` (login*) | `oauth` / `signup`(`login_begin` 전용; 브라우저 콜백에서는 진입점을 구분할 수 없어 결과는 일괄 `oauth`로 기록) / `refresh_token` / `import` |
| `item_count` | 이번 큐 등록 수량: 일러스트는 페이지 수, 소설은 편 수, 일괄 다운로드는 작품 수(페이지 수는 소비자가 전개해야 알 수 있음) |
| `action_type` | 액션 큐의 type: `illust_bookmark` / `novel_bookmark` / `user_follow` |
| `search_type` | `illust` / `novel` / `user`(결과 페이지의 현재 탭) |
| `query_kind` | `keyword` / `url`(링크 붙여넣기 바로가기) / `numeric_id`(순수 숫자 ID 바로가기) |
| `trigger` | `navigation`(키워드를 가지고 검색 페이지 진입: 태그 클릭, 인기 태그, 딥링크 등) / `in_page`(검색 페이지 내에서 엔터, 칩 변경, 필터 변경) |
| `term_count` | 공백 기준으로 나눈 키워드 개수, 단일 태그 탐색과 조합 검색 구분용 |
| `reason` (실패류) | `http_<상태코드>`, `decode_json`, `network_timeout` / `network_dns` / `network_tls` / `network_connect` / `network_socket` / `network_cronet` / `network_io` / `network_cancelled`, `unexpected`; 다운로드 전용 `storage_full` / `storage_permission` / `storage_unavailable`; 로그인 전용 `missing_code` / `missing_verifier` / `persist_failed` |
| `reason` (logout) | `user` / `token_invalid` |

**집계 기준**

- 다운로드는 **요청**을 기록합니다. 기다릴 수 있는 서버 측 정답이 없으며, 버튼을 누른 것 자체가 하나의 프로덕트 행동이기 때문입니다. 성공량 ≈ 요청 페이지 수 − 실패 페이지 수.
  페이지별 성공을 일일이 기록하지 않는 이유는 작가 전체 작품 일괄 다운로드 한 번에 수만 페이지가 발생해 한 명의 사용자가 전체 통계를 덮어버릴 수 있기 때문입니다.
- 실패류 이벤트에는 프로세스 수준 상한(quota)을 둡니다. 네트워크 단절 시 한 화면의 수십 개 요청이 동시에 실패하거나 일괄 다운로드가 수백 페이지 연속 실패할 때 상한이 없으면
  실제 분포가 왜곡됩니다. 실패**율**을 볼 때는 이벤트 수를 요청 수로 나누지 말고 「실패가 발생한 세션 비율」을 사용하세요.
- `reason`은 예외 **타입**과 상태 코드로만 분류하며, 응답 본문을 읽거나 message를 값으로 사용하지 않습니다(본문은 일회성이고
  오류 문구 매핑에서 이미 Cloudflare 차단을 판별하기 위해 읽으며, message는 카디널리티가 무한함).

## 6. 사용자 속성

| 속성 | 값 | 갱신 시점 |
|---|---|---|
| `login_state` | `logged_in` / `guest` | 로그인 / 계정 전환 / 로그아웃 |
| `pixiv_premium` | `true` / `false`(알 수 없을 때는 비움, 추측 금지) | 위와 동일 |
| `app_channel` | `github` / `google` | 콜드 스타트 |
| `theme_mode` | `light` / `dark` / `system` | 콜드 스타트 |
| `detail_ui` | `v3` / `classic` | 콜드 스타트 |
| `app_locale` | 언어 태그(예: `zh-CN`); 시스템 설정 따름일 때는 `system` | 콜드 스타트 |

설정 계열 속성은 변경 후 다음 콜드 스타트 시 갱신되며, 사용자군 세그멘테이션 용도로는 충분합니다.

## 7. GA4 콘솔 설정 (1회성)

커스텀 파라미터는 맞춤 측정기준 / 측정항목으로 등록하지 않으면 탐색(Explore)과 표준 보고서에서 **보이지 않습니다**(DebugView에서는 보임).
등록은 등록 이후 수집된 데이터부터 적용되므로 빠를수록 좋습니다.

**관리 → 맞춤 정의 → 맞춤 측정기준 (범위: 이벤트)**

`surface`, `nav`, `action`, `visibility`, `action_type`, `reason`, `search_type`, `query_kind`, `trigger`

(`method`, `content_type`은 GA4 사전 정의 측정기준이므로 등록할 필요 없습니다.)

**맞춤 측정항목 (범위: 이벤트, 측정 단위: 표준)**

`item_count`, `term_count`

**맞춤 측정기준 (범위: 사용자)**

`login_state`, `pixiv_premium`, `app_channel`, `theme_mode`, `detail_ui`, `app_locale`

**주요 이벤트**: `bookmark`, `follow`, `download`, `login`.

무료 버전 상한은 이벤트 측정기준 50개, 사용자 측정기준 25개, 측정항목 50개이며 현재는 한참 여유가 있습니다.

## 8. 디버깅

```bash
# DebugView에서 실시간 이벤트 확인 (debug 패키지명 com.pixivanced.app.debug, release는 com.pixivanced.app)
adb shell setprop debug.firebase.analytics.app com.pixivanced.app.debug
# debug 빌드에서는 매 이벤트마다 로그 1줄 출력
adb logcat -s Analytics
# 사용 후 비활성화
adb shell setprop debug.firebase.analytics.app .none.
```

## 9. 이벤트 추가 절차

1. 먼저 본 문서 §5에 기록 시점, 파라미터, 값, 집계 기준을 명확히 작성합니다.
2. `Analytics.Event` / `Param`에 상수를 추가하고 `ALL`에 등록합니다. 값이 유한한 파라미터는 `wire`를 가진 enum으로 만듭니다.
3. `Analytics`에 비즈니스 목적에 맞는 이름의 메서드를 추가하고, 호출부는 비즈니스 객체만 전달하며 호출 지점에서 직접 Bundle을 조립하지 않습니다.
4. `AnalyticsContractTest`를 실행합니다(이름 길이, snake_case, 예약어 검사).
5. 새 파라미터를 GA4 콘솔에 등록합니다(§7).

금지 사항: 동적 문자열을 조합해 파라미터 값으로 사용하는 것(측정기준 카디널리티 상한 초과 시 모두 `(other)`로 묶임), 호출 지점에서 직접
`FirebaseAnalytics.logEvent`를 호출하는 것, 이벤트 추적을 위해 `:feeds` 프레임워크나 액션 큐의 시맨틱을 변경하는 것.
