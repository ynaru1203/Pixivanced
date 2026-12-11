# :feeds —— 목록 프레임워크

앱 전체의 목록 페이지(홈 추천, 사용자 작품, 랭킹, 북마크, 댓글란, 피드, 상세 페이지 각 섹션 등 수백 개)가
동일한 뼈대를 공유합니다: `FeedSource`가 데이터를 제공하고, `FeedRenderer`가 항목을 그리며, `FeedViewModel`이 상태 머신을 관리하고,
`FeedFragment`가 둘을 연결해 새로고침 / 페이지네이션 / 빈 상태 / 오류 상태 / 스켈레톤 UI를 담당합니다.

이 뼈대 자체는 pixiv와 무관하므로 `:app`에서 독립적인 Android library로 분리했습니다.

---

## 1. 모듈 경계

`:feeds`의 namespace와 패키지 이름은 모두 `ceui.pixiv.feeds`로 **분리 전과 완전히 동일**하므로,
`:app`의 108개 소비 측에서 import를 단 한 줄도 수정하지 않았습니다.

**모듈 내부**(pixiv 의존성 제로, androidx + coroutines + gson + timber만 참조):

| 관심사 | 타입 |
| --- | --- |
| 데이터 계약 | `FeedSource` / `FeedPage` / `FeedItem` / `FeedLoadPhase` |
| 상태 머신 | `FeedViewModel` / `FeedUiState` / `LoadState` / `feedViewModels()` |
| 렌더링 | `FeedRenderer` / `feedRenderer()` / `FeedCell` / `FeedAdapter` / `AppendFooter` |
| 페이지 기본 클래스 | `FeedFragment` + `fragment_feed.xml` |
| 첫 화면 스켈레톤 | `FeedSkeletonView` 및 6개 하위 클래스 |
| 로컬 우선 캐시 **추상화** | `FeedCacheBackend` / `FeedCacheRecord` / `FeedFirstPageCache` / `feedCacheWriteScope` |

**`:app`에 남는 항목**:

| 항목 | 내리지 않는 이유 |
| --- | --- |
| `feeds/pixiv/` (`PixivFeedSource` / `replayNextUrl`) | `Client` / `KListShow`를 알고 있으며 pixiv `nextUrl` 페이지네이션 프로토콜의 브리지 역할을 합니다. 코드에도 원래 「코어는 pixiv에 대해 전혀 모르며, 프로토콜 지식은 이 하위 패키지에 모은다」고 명시되어 있었습니다. |
| `RoomFeedCacheBackend` / `defaultFeedCacheBackend` / `feedFirstPageCache()` | 스냅샷 테이블 `feed_cache_table`과 38→39 마이그레이션이 `AppDatabase`에 붙어 있으므로, 선택적 기능 하나 때문에 Room을 프레임워크로 끌어들이지 않아야 합니다. |
| `ShaftFeedHost` | 테마 색상 / 빈 상태 일러스트 / 오류 문구 / Toast / 네트워크 상태 (아래 참조). |

의존 방향은 항상 `ui → feeds.pixiv → feeds`입니다.

## 2. 호스트 연결 방식

프레임워크는 `V3Palette`, `Toaster`, `NetworkStateManager`, `getHumanReadableMessage`를 알지 못하지만,
`FeedFragment`는 테마에 맞는 새로고침 인디케이터와 빈 상태를 그려야 하고 로딩 실패를 사람이 읽을 수 있는 문구로 표시해야 합니다.
이는 **프로세스 단위이며 구체적인 페이지와 무관한** 일이므로, 한 번만 장착하는 위임 객체 `FeedHost`를 사용합니다.

```kotlin
// Shaft.onCreate(), 첫 번째 목록 페이지가 생성되기 전에 반드시 호출해야 함
ShaftFeedHost.install()
```

`FeedHost`의 모든 메서드에는 기본 구현(framework attr 색상 / 시스템 Toast / 네트워크 미연동)이 있어
장착하지 않아도 실행되지만, 꾸미지 않은 AOSP 목록처럼 보입니다. 덕분에 이 모듈은 본 앱과 분리해 독립적으로 사용할 수 있습니다.

`FeedFragment`의 `protected open` 훅 대신 전역 위임 객체로 만든 이유는 단 하나입니다.
수백 개의 목록 페이지가 모두 `FeedFragment`를 **직접** 상속하므로, 훅으로 만들면 모든 페이지마다 똑같은 연결 코드를 작성해야 하기 때문입니다.

## 3. 분리 과정에서 겪은 두 가지 이슈

- **AGP 8 기본 non-transitive R**: `:app`에서 옮겨진 리소스(`@layout/fragment_feed`,
  `@color/feed_skeleton_block` 등)를 참조할 때는 반드시 `ceui.pixiv.feeds.R.xxx`로 작성해야 합니다. 리소스 병합만으로는
  XML(`@layout/fragment_feed`)에서만 자동 동작하고 Kotlin/Java 측에서는 동작하지 않습니다.
- **문구는 프레임워크와 함께 모듈에 위치** (`empty_list_1` / `list_load_failed_tap_retry` /
  `feed_error_tap_retry` / `feed_append_paused_tap_to_continue`, 7개 locale 모두 포함). `scripts/sort_locale_strings.py`와
  `scripts/find_missing_used_strings.py`의 기본 경로가 `app/src/main/res`로 하드코딩되어 있으므로,
  이 스크립트들을 실행할 때는 경로를 `feeds/src/main`으로 명시해야 합니다. 두 스크립트의 인자 이름이 다릅니다:
  `find_missing_used_strings.py`는 `--source-root` / `--source-values` / `--target`,
  `sort_locale_strings.py`는 `--master` / `--target`을 사용합니다.
- **`:app:lintGithubDebug`가 이 2,500줄을 더 이상 커버하지 않음**: AGP는 기본적으로 의존 모듈을 lint하지 않습니다
  (`checkDependencies` 기본값 false). `:feeds`를 수정했다면 `./gradlew :feeds:lintDebug`를 별도로 실행해야 합니다.
  `:app`에 `checkDependencies`를 켜지 않은 이유는, `:models` / `:progressmanager` 같은 기존 모듈의 누적 문제까지 원래부터 빨간불인 app lint에 한꺼번에 쏟아붓지 않기 위함입니다.

---

## 4. 페이지네이션 속도와 예산 (`FeedPagingPolicy`)

하단 도달 프리페치에는 간격 제한이 없습니다. `FeedAdapter.onBind`가 끝부분 6개 항목에 진입하면 `loadMore()`를 호출하고, 페이지가 커밋되면
`FeedFragment.rearmPaginationIfNearEnd`가 한 번 더 보충합니다. 한 페이지에 표시 가능한 항목이 한두 개만 남고(나머지는 R-18 /
뮤트 등 로컬 필터로 걸러지며, 필터링은 `FeedSource.load`의 mapper에서 일어나므로 프레임워크 입장에서는 「얇은 페이지」로만 보임)
그 한두 개가 바인딩되자마자 다시 프리페치 영역에 들어가면, 간격 없이 페이지가 연속으로 넘어갑니다. 온라인 텔레메트리에서 한 번의 검색으로 48초 동안
89페이지를 넘겨 pixiv의 5,000개 offset 상한까지 직행한 사례가 모두 이 형태였으며, 사람이 실제로 본 경우는 하나도 없었습니다.

따라서 `FeedViewModel`은 **첫 화면 이후의 모든 네트워크 페이지네이션**(빈 페이지 추가 로드 각 hop 포함)에 두 개의 게이트를 적용하며,
파라미터는 `FeedSource.pagingPolicy()`에서 가져옵니다(기본값 `FeedPagingPolicy.Default`, 프레임워크 전체 공통).

- **최소 간격** `minPageIntervalMs`(기본 1초): 연속된 두 `loadMore` 네트워크 페이지는 이전 페이지 응답 시점부터 최소 이 시간만큼 떨어져야 합니다.
  대기는 append가 Loading 상태로 전환된 뒤에 발생하므로(footer 스피너 회전) 프리페치 신호가 유실되지 않으며, 당겨서 새로고침 시 기존처럼 취소됩니다. 새로고침 전체 체인(첫 화면 + 빈 페이지 추가 로드)과 새로고침 후 첫 번째 페이지네이션은 제한받지 않습니다.
  이는 사용자 액션이고 추가 로드에는 hop 하드 상한이 있어 폭주하지 않으며, 이를 스로틀링하면 필터가 강한 사용자(#729)의 첫 화면 대기 시간만 불필요하게 늘어나기 때문입니다.
- **연속 페이지네이션 예산** `maxAutoPages`(기본 30페이지): 폭주와 사람 조작의 차이는 몇 페이지를 넘겼느냐가 아니라 페이지 사이에
  멈춰서 보았는가입니다(온라인에서 사람의 집중 탐색은 페이지당 12–20초, 폭주는 페이지당 2.4초 이하). 두 페이지 사이의 간격이
  `burstIdleResetMs`(기본 5초) 이상이면 예산이 0으로 초기화되므로, 본인 계정의 북마크나 팔로우 피드를 아무리 깊게 넘겨도 걸리지 않습니다.
  연속으로 예산을 모두 소진하면 `FeedUiState.appendPaused`가 설정되고 이후 스크롤 트리거는 모두 무시되며 footer가
  「탭하여 더 불러오기」로 바뀝니다. 사용자가 한 번 탭해 `continueAppend()`를 호출하면 예산이 다시 주어집니다. 예산 판정은 빈 페이지 추가 로드
  (`MAX_EMPTY_PAGE_HOPS`)보다 먼저 수행되므로 얇은 페이지와 전체 필터링된 빈 페이지가 동일한 예산을 소모합니다.

네트워크 비용이 없는 데이터 소스(로컬 DB)는 `pagingPolicy()`를 오버라이드해 `FeedPagingPolicy.Unlimited`를 반환할 수 있습니다.
`refreshAfterCacheHit()`와 동일한 계약으로, 매번 즉시 읽고 순수 메모리 연산이며 예외를 던지지 않습니다.
