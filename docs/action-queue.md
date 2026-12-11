# :actionqueue —— 영속적 속도 제한 액션 큐

북마크 / 북마크 해제 / 팔로우 / 언팔로우 같은 쓰기 작업은 과거에 **클릭할 때마다 즉시 요청을 전송**했습니다. 하트를 연타하거나, 일괄 팔로우하거나, 위젯에서 빠른 북마크를 누르면 수백 밀리초 안에 여러 개의 POST 요청이 나가 쉽게 pixiv 429를 맞았습니다.
이전까지 전체 흐름에는 어떠한 스로틀링, 중복 제거, 백오프도 없었습니다(`Client.kt` / `Retro.java`의 OkHttp 체인에는 header와 token 인터셉터만 있었고, `AppError.RateLimited`는 문구 생성에만 쓰였습니다).

이 모듈은 이러한 동작을 다음과 같이 바꿉니다: **큐에 넣자마자 즉시 반환 → 백그라운드에서 최소 간격에 맞춰 직렬 전송 → 속도 제한에 걸리면 큐 전체 쿨다운 후 자동 재시도 → 프로세스가 종료되어도 다음 실행 시 이어서 전송**.

---

## 1. 모듈 경계

`:actionqueue`는 독립된 Android library(`ceui.pixiv.actionqueue`)로, **pixiv에 대한 의존성이 전혀 없습니다** —— retrofit / okhttp / gson / `:models`를 참조하지 않습니다. 오직 「type이 있는 불투명 payload 문자열」과 「하나의 suspend 실행기」만 인식합니다.

의존성은 room + coroutines뿐입니다. 실행기(`ActionHandler`)는 `:app`에서 구현하고 등록합니다.

### app에 넣지 않고 별도 module로 분리한 이유

- **데이터베이스 격리**: 메인 DB인 `AppDatabase`는 이미 v41, 수동 migration 19개, 테이블 24개 규모입니다.
  테이블 하나만 추가해도 기존 모든 테이블에 마이그레이션 위험을 지워야 합니다. 이 모듈은 자체 DB인
  `pixiv_action_queue.db`(v1)를 사용하므로 업그레이드가 서로 영향을 주지 않습니다. 같은 저장소의 `ChatDatabase`가 이러한 선례입니다.
- **테스트 용이성**: 핵심 스케줄링 로직이 Android에 의존하지 않아 순수 JVM 단위 테스트에서 가상 시간으로 완주할 수 있습니다.

### 저장소 기존 관례와의 의도적 차이

| 관례 | 본 모듈 | 이유 |
|---|---|---|
| `object` 싱글턴 + `init(context)` | 주입 가능한 일반 class | `object`의 전역 가변 상태가 테스트 간에 누수되고 시간과 저장소를 교체할 수 없어 사실상 단위 테스트 불가 |
| `allowMainThreadQueries()` | 미사용 | 켜 두면 「실수로 메인 스레드에서 DB를 읽는 문제」를 가릴 뿐임 |
| DAO 블로킹 방식 | 전체 suspend | 모든 접근이 코루틴 내부에서 이루어짐 |
| `fallbackToDestructiveMigration` | 미사용, 수동 migration | 큐에 들어 있는 것은 사용자가 눌렀지만 아직 반영되지 않은 북마크이므로 파괴적 마이그레이션은 이를 조용히 날려버림 |

`exportSchema = true`이므로 `actionqueue/schemas/`는 **함께 커밋해야 합니다** —— 수동 migration의 전제 조건입니다.

---

## 2. 핵심 API

```kotlin
// 큐 등록 요청
ActionRequest(
    type      = "illust_bookmark",       // handler 탐색용
    dedupeKey = "illust_bookmark:12345", // 병합용
    payload   = """{"id":12345,...}""",  // 큐는 내용을 해석하지 않음
    coalesce  = true,                    // 기본값: 동일 key의 PENDING 병합
    gapMs     = 0,                       // 0 = 전역 minGapMs 사용
)

// 소유권: 행 등록 시 owner(app 측에서 로그인 uid 전달)를 기록하고, 조회/집계/병합 모두 이를 기준으로 필터링.
// DB가 로그인 상태를 넘어 영속되므로 소유권을 나누지 않으면 A가 다 못 보낸 북마크가 B의 token으로 전송됨.
ActionQueue(..., owner = { SessionManager.loggedInUid.toString() })

// 실행기 (app 측 구현)
fun interface ActionHandler {
    suspend fun execute(action: PendingAction): ActionOutcome
}

sealed interface ActionOutcome {
    object Success                                            // 행 삭제
    data class Retry(retryAfterMs: Long?, cause: Throwable?)  // 큐 전체 쿨다운 후 재시도
    data class Fail(reason: String, cause: Throwable?)        // 최종 상태, 더 이상 재시도 안 함
}
```

`ActionQueue`는 외부에 `events: SharedFlow<ActionEvent>`(성공 / 재시도 중 / 최종 실패), `state: StateFlow<QueueState>`, `pause()` / `resume()` / `retryAllFailed()` / `forget(id)`(실패 피드백 처리 후 행 삭제) / `clearFailed()`도 제공합니다.

`ActionEvent.Failed`에는 `supersededByPending`이 포함됩니다: 동일 `dedupeKey`에 더 최신 의도가 쌓여 있는 상태이므로 이때는 **롤백하지 마세요** (4.7 참조).

---

## 3. 메인 루프

```
while (isActive) {
    if (일시정지 || gate 닫힘)        -> idlePollMs 동안 대기
    if (now < 쿨다운 종료 시각)        -> 쿨다운 종료까지 대기
    if (now < 다음 허용 실행 시각)     -> 해당 시각까지 대기            ← 스로틀링
    PENDING 상태이면서 notBefore <= now인 항목 1건 조회, 없으면 대기
    RUNNING 표시 → handler.execute() → 결과에 따라 삭제 / 재예약 / 실패 표시
    다음 허용 실행 시각 = now + max(minGapMs, 현재 항목 gapMs)
}
```

깨우기는 `Channel<Unit>(CONFLATED)`에 의존하며, **Room의 `Flow`로 consumer를 구동하지 않습니다** —— `DownloadQueueDao` 주석에 이 함정이 기록되어 있습니다: 고빈도 UPDATE 환경에서 `InvalidationTracker`가 첫 번째 emit 이후 조용히 더 이상 트리거되지 않는 현상이 있습니다.

---

## 4. 주요 설계 결정

### 4.1 delay의 의미 = 실행 간격, 등록 후 지연이 아님

429가 제한하는 것은 단위 시간당 요청 수이므로 스로틀링 지점은 반드시 소비 측의 실행 간격이어야 합니다. 따라서 2초는 「이전 항목 실행 완료 → 다음 항목 실행 시작」 사이의 최소 간격입니다. **콜드 스타트 후 첫 번째 항목은 즉시 실행**되며 불필요하게 한 간격을 기다리지 않습니다.

### 4.2 큐 등록 병합 —— 할당량을 아끼는 가장 효과적인 방법

하트를 연타하면 북마크 → 취소 → 북마크가 발생합니다. `dedupeKey` 기준으로 교체식 등록(같은 트랜잭션에서 동일 key의 PENDING을 먼저 삭제한 뒤 삽입)을 수행해 동일 대상에 대해 사용자의 **마지막 의도만** 남기며, 세 번 클릭해도 최종적으로는 요청 1건만 전송합니다.

이미 RUNNING 상태인 행은 삭제할 수 없으므로(요청이 진행 중), 이때 새 행은 정상적으로 대기열에 들어가고 handler의 멱등성으로 수렴합니다.

### 4.3 429 → 단건 백오프가 아닌 큐 전체 쿨다운

429는 계정 단위의 속도 제한입니다. 실패한 항목만 백오프하고 뒤따르는 항목을 그대로 보내면 계속 제한에 부딪힐 뿐입니다. `Retry`를 만나면 전체 consumer가 쿨다운에 들어가고, 해당 행은 `attempt+1` 상태로 PENDING으로 되돌아가며 **원래 id를 유지**합니다(FIFO 위치 유지).

백오프는 30s → 60s → 120s → 최대 300s이며 ±20% 지터를 적용합니다(여러 작업이 동시에 복구되어 다시 한꺼번에 부딪히는 것을 방지). 응답에 `Retry-After`가 있으면 지수 백오프 상한을 넘더라도 서버 값을 따르되, 신뢰 상한선인 `maxRetryAfterMs`(30분)를 둡니다 —— `Retry-After: 86400` 하나가 프로세스 종료 시점까지 큐 전체를 얼려버릴 수 있으며, 얼어 있는 동안 사용자가 북마크를 누를 때마다 하트만 빨개지고 실제로는 감감무소식인데 화면상으로는 큐가 멈췄는지 알 수 없기 때문입니다. 임의의 요청이 1건이라도 성공하면 0으로 초기화됩니다.

**쿨다운 값은 메모리에만 두지 않고 DB(`queue_meta` 테이블)에 저장**합니다: 쿨다운은 수 분씩 지속되는데, 「백그라운드에서 몇 분 대기하다가 시스템에 의해 회수되는 상황」이야말로 이 시간 창에서 가장 자주 일어나는 일입니다. 메모리에만 저장하면 다음 실행 시 `notBefore=0`인 행 한 무더기를 들고 아직 만료되지 않은 동일한 계정 단위 속도 제한에 제자리에서 다시 부딪히게 됩니다.

다만 DB에서 읽어 올 때는 **시스템 시계 오류로 기록된 비정상적인 값을 잘라내야(clamp)** 합니다. DB에 저장되는 것은 절대 시각이고 `Clock.SYSTEM`은 wall clock입니다: RTC가 고장 난 기기는 부팅 시 과거로 치우친 시간을 갖는 경우가 흔한데, 이때 429를 한 번 맞으면 「과거로 치우친 시간 + 쿨다운」이 종료 시각으로 기록되고 이후 NTP가 시계를 정상으로 맞추면 `now < cooldownUntilMs`가 영원히 참이 되어버립니다. 쿨다운을 초기화하는 경로는 「어떤 액션의 실행 성공」과 `retryAllFailed()` 두 가지뿐인데 전자는 큐가 얼어 있는 한 절대 실행될 수 없으므로 앱을 재설치할 때까지 큐가 조용히 멈춰 있게 됩니다. `start()` 시 `QueuePolicy.maxPossibleCooldownMs`(지수 백오프 상한에 지터를 더한 값과 `maxRetryAfterMs` 중 큰 값, 즉 단일 쿨다운의 상한)로 한 번 잘라냅니다: 정상 값이라면 정의상 이 상한 안에 있으므로 단 하나도 짧아지지 않습니다. **잘라낸 뒤에는 DB에 다시 써야 합니다** —— 메모리만 수정하면 매 콜드 스타트마다 잘못된 값을 기준으로 다시 잘라내느라 프로세스가 끝날 때까지 헛되이 얼어 있게 되며, DB에 다시 써 두면 절대 시각이므로 실제 시간이 지나면 자연스럽게 치유됩니다.

병합 등록 시 삭제되는 PENDING 행이 백오프 중이라면(`attempt > 0` / `notBefore`가 미래), 새 행이 그중 가장 큰 `attempt`와 `notBefore`를 **상속**받습니다. 상속받지 않으면 사용자가 계속 실패하는 대상을 반복해서 누를 때마다 재시도 예산이 0으로 초기화되어 해당 액션은 영원히 `maxAttempts`에 도달하지 못하고 최종 실패 판정도 롤백도 되지 않은 채 빨간 하트만 걸려 있게 되며, 매 시도마다 전체 큐의 쿨다운만 끌어올려 다른 모든 북마크와 팔로우까지 연루시킵니다.

### 4.4 멱등성은 필수 계약

프로세스는 「요청은 이미 전송되었으나 응답이 돌아오기 직전」인 순간에 종료될 수 있습니다. 다음 실행 시 `resurrectRunning()`이 남아 있는 RUNNING 항목을 PENDING으로 되돌려 다시 실행하므로 **동일한 액션이 두 번 실행될 수 있습니다**. 북마크/팔로우는 본래 멱등합니다(pixiv는 중복 북마크에 성공을 반환). 향후 비멱등 액션(댓글 작성, 쪽지 전송)을 연결하려면 payload에 비즈니스 중복 제거 ID를 담고 서버 측에서 이를 보장해야 합니다.

### 4.5 성공 시 즉시 삭제, 실패 피드백 완료 후에도 삭제

액션은 일시적이므로 SUCCESS 행을 남겨 둘 의미가 없으며 무한히 비대해질 뿐입니다. FAILED는 잠시 보관하다가 app 측에서 롤백과 안내를 마친 뒤 `forget(id)`로 삭제합니다 —— 현재 FAILED 행을 볼 수 있는 화면은 전혀 없으므로 남겨 두면 최대 500자의 오류 텍스트만 계속 쌓입니다. 이전 프로세스에서 남은 FAILED는 시작 시 일괄 정리합니다: 해당 낙관적 상태는 프로세스와 함께 사라졌고 재시작 후 화면의 북마크 상태는 어차피 서버의 실제 값이므로 롤백할 수도 없고 아무도 보지 않습니다.

### 4.5b 저장 계층 장애가 소비자를 죽여서는 안 됨

`step()` 내부의 모든 `store.*` 호출은 try/catch로 감싸여 있습니다. 디스크가 가득 차거나 DB가 손상되었을 때 예외가 밖으로 새어 나가면 `CoroutineExceptionHandler`가 없는 scope에서 `loopJob`이 죽어 버립니다 —— 프로세스가 크래시할 뿐만 아니라 그 프로세스가 살아 있는 남은 시간 동안 모든 북마크가 낙관적 상태만 갱신되고 영원히 전송되지 못합니다. 오류가 발생하면 `onError`로 보고하고 한 턴 쉰 뒤 다시 시도합니다.

등록도 마찬가지입니다: `enqueue()`는 요청을 `Channel(UNLIMITED)`에 넣고 **단일** 소비 코루틴이 순서대로 DB에 기록합니다. 각자 `scope.launch`를 해서는 안 됩니다 —— 그런 코루틴들은 멀티스레드 IO 풀에 떨어지므로 빠르게 두 번 클릭(북마크, 취소)했을 때 나중에 보낸 요청이 먼저 DB에 기록되고 뒤이어 먼저 보낸 요청이 이를 병합해 덮어버려, 결과적으로 큐는 「북마크」를 보내는데 화면에는 「미북마크」로 표시되고 영원히 자가 치유되지 않는 문제가 발생합니다.

### 4.6 로그인 상태 게이트 + 계정 소유권

미로그인 상태에서는 consumer가 항목을 꺼내지 않고 대기만 합니다. 그렇지 않으면 로그아웃 상태에서 큐 전체가 모두 401을 맞아 재시도 횟수를 헛되이 소모하고 사용자의 실제 북마크 의도를 최종 실패로 만들어 버립니다.

「로그인 여부」만 확인해서는 부족합니다: DB는 로그인 상태를 넘어 영속되며 `Common.logOut`도 프로세스를 죽이지 않습니다. A가 북마크 20개를 연타해 큐가 4개만 보낸 상태에서 로그아웃하고 B로 로그인하면, 남은 16개가 B의 token으로 전송되어 B의 계정에 북마크됩니다. 따라서 모든 행에 `owner`(등록 시점의 로그인 uid)를 기록하고 조회/집계/병합 모두 이를 기준으로 필터링합니다. A의 행은 A가 다시 로그인했을 때만 이어서 전송됩니다.

### 4.7 낙관적 UI 및 롤백

UI는 클릭 후 네트워크를 기다리지 않고 로컬 상태를 즉시 변경합니다. `ActionEvent.Failed`일 때만 롤백합니다(`Retrying`은 다시 시도할 것이므로 그때 롤백하면 하트가 왔다 갔다 깜빡입니다).

「이 실패를 롤백해야 하는가」의 판단 기준은 `supersededByPending`이지 **현재 값 비교가 아닙니다**: 북마크 → 취소 → 북마크 후에는 현재 값과 실패한 항목의 값이 공교롭게 같아지므로 값 비교를 하면 롤백 가능으로 오판해 아직 나가지 않은 사용자의 최신 의도를 덮어써 버립니다. 큐는 Failed를 브로드캐스트하기 전에 「동일 owner, 동일 dedupeKey에 아직 PENDING이 남아 있는지」 한 번 조회해 플래그를 세우고, UI는 이를 보고 롤백을 건너뜁니다(안내 토스트도 띄우지 않음 —— 사용자에게 보이는 상태가 곧 마지막으로 누른 상태이기 때문입니다). 값 비교 가드는 여전히 유지하는데, 이는 큐 외부에서 상태를 바꾼 경로(예: 상세 페이지에서 방금 서버로부터 실제 값을 새로고침한 경우)를 막기 위함입니다.

**클릭 시점에 분석 이벤트를 전송하지 않습니다.** 그 순간에는 요청이 아직 나가지 않았고 이후 속도 제한으로 재시도를 모두 소진하거나 작품이 삭제되어 최종 실패 및 롤백될 수 있는데, 이미 전송된 이벤트는 되돌릴 수 없어(프로토콜에 역방향 이벤트가 없음) 커뮤니티 인기 순위가 한 번도 발생하지 않은 북마크들로 집계되는 문제가 생깁니다. 이벤트는 `ActionEvent.Succeeded` 시점에 전송하도록 변경했습니다.

**클릭 시점에 「성공」 토스트를 띄우지 않습니다.** 같은 이유로 큐가 쿨다운 중이거나 게이트에 막혀 있을 수 있는데 그때 성공을 알리는 것은 사용자를 속이는 것이며, 몇 분 뒤 최종 실패 시 「작업 실패」 토스트를 추가로 띄우면 앞뒤가 모순됩니다. 피드백은 버튼/하트 자체가 담당합니다.

---

## 5. app 측 연결

```
Shaft.onCreate
  └─ PixivActionQueue.init(this)     // SessionManager.initialize / EventReporter.init 이후
       ├─ IllustBookmarkHandler / NovelBookmarkHandler / UserFollowHandler 등록
       ├─ gate = { SessionManager.isLoggedIn }
       ├─ owner = { SessionManager.loggedInUid.toString() }
       ├─ start()
       ├─ 이전 프로세스에서 남은 FAILED 행 정리
       └─ events 구독: 성공 시 이벤트 보완 전송; 최종 실패 시 ObjectPool 롤백 + toast + 해당 행 forget
          (구독 scope에는 CoroutineExceptionHandler가 포함되어 있고, 각 이벤트마다 개별 try/catch 적용 ——
           처리할 수 없는 이벤트 하나가 전체 구독을 죽여 이후 모든 실패가 롤백도 안내도 되지 않는 사태 방지)
```

UI는 모두 파사드 `PixivActions`(`ceui.pixiv.actions`)를 거칩니다:

```kotlin
PixivActions.toggleIllustBookmark(illust)
PixivActions.toggleNovelBookmark(novel)
PixivActions.setUserFollow(userId, follow = true, restrict = Params.TYPE_PUBLIC)
```

파사드는 ObjectPool 낙관적 업데이트 → 큐 등록을 담당합니다. 이벤트 추적은 큐가 서버 확인 후 보완 전송합니다.

북마크의 기본 공개 여부는 `PixivActions.defaultBookmarkRestrict()`를 통해 「비공개 북마크」 설정을 읽습니다 —— 저장소의 모든 북마크 진입점이 이 스위치를 존중하므로, 파사드가 임의로 `public`을 고정하면 사용자가 명확히 비공개를 원한 북마크를 프로필에 공개로 걸어 버리는 셈이 됩니다.

**일괄 진입점**(일괄 선택 페이지 하단 바, issue #974)도 같은 파사드 안에 있으며, 단순히 `setIllustBookmark`를 순환 호출합니다:

```kotlin
val enqueued = PixivActions.setIllustBookmarks(illusts, bookmark = true)  // 실제 큐에 등록된 건수 반환
PixivActions.pendingIllustBookmarkCount(illusts, bookmark = true)         // 실행 전 몇 건 전송할지 먼저 확인
PixivActions.setNovelBookmarks(novels, bookmark = true)                   // 소설 버전, 동일 의미
PixivActions.pendingNovelBookmarkCount(novels, bookmark = true)
PixivActions.estimatedQueueMinutes(count)                                 // 전체 전송 예상 소요 시간(분)
```

소설 쪽에는 「북마크 후 작가 자동 팔로우」가 **없습니다** —— 단일 소설 카드에도 원래 없으므로 일괄 작업에서 뜬금없이 부수 효과를 추가해서는 안 됩니다. 페이지는 두 개(`BulkSelectV3Fragment` / `NovelBulkSelectV3Fragment`)인데, 다운로드 백엔드, 모델, 내보낼 수 있는 대상이 모두 다르기 때문이며 공용으로 쓰는 것은 이 파사드와 하단 바의 MD3-E 버튼 drawable뿐입니다.

「어떻게 보낼지」는 전부 큐의 일이며 일괄 측에서 하나도 중복 구현하지 않습니다. 파사드는 일괄 계층에서 단건에는 필요 없는 세 가지만 추가로 처리합니다: 이미 목표 상태인 항목 제외(그렇지 않으면 토스트의 숫자가 실제 전송될 요청 수와 다름), 청크 단위 `yield`(항목마다 여러 ObjectPool 표시를 쓰고, 브로드캐스트를 보내고, MMKV를 한 번씩 건드리므로 수천 개를 연속 실행하면 프레임 드랍 발생 —— 주의: scope에 `Main.immediate`를 쓰면 `yield()`가 no-op으로 퇴화해 청크 분할이 무의미해짐), 그리고 항목별 try/catch(한 곳에서 예외가 발생하면 루프가 즉시 끝나고 나머지 항목이 조용히 누락됨).

소요 시간 추정은 `PixivActionQueue.estimatedMinutes`에 둡니다: 속도는 큐가 정하는 것이므로(`MIN_GAP_MS`) 호출자가 상수를 추측하게 해서는 안 됩니다. 한 번에 수백 건이면 십여 분이 걸리는데 확인 대화상자에 명시하지 않으면 사용자가 동작하지 않는다고 오해합니다.

HTTP 상태 코드를 `ActionOutcome`으로 변환하는 로직은 `PixivActionHandlers.kt`에 있습니다: 429 / 408 / 400 / 401 / 403 / 5xx / IOException → `Retry`, 나머지 → `Fail`. 400도 재시도합니다: 이는 pixiv가 「access token 만료」를 표현할 때 쓰는 코드로, 정상적으로는 `TokenFetcherInterceptor`가 체인 내부에서 갱신 후 재전송하지만 여기까지 내려왔다면 그 갱신 자체가 실패했다는 뜻입니다(네트워크 연결 직후 refresh 타임아웃 등). 최종 실패로 판정하면 잠깐의 네트워크 출렁임에도 하트가 되돌아가 버리지만, 그때쯤이면 token은 대부분 이미 갱신되어 2초 뒤 같은 요청이 성공할 수 있습니다. 정말 파라미터가 잘못된 경우라면 5회 후 똑같이 최종 실패로 수렴합니다.

---

## 6. 마이그레이션 현황

**마이그레이션 완료** (V3 suspend 쓰기 경로):

- `DetailFeedSupport.toggleIllustBookmark` / `toggleNovelBookmark`
  → 호출자 `IllustSeriesFragment` / `NovelSeriesFragment` / `NovelTextFragment`
- `NovelFeedFragment.toggleNovelLike` (소설 카드; 북마크 후 자동 팔로우도 함께 큐 등록)
- `NovelReaderV3ViewModel.toggleBookmark` (V3 리더; 상세 페이지와 동일한 ObjectPool을 진실의 원천으로 사용하므로 한쪽은 큐에 넣고 한쪽은 직접 보내면 서로의 북마크를 지워버림)
- `UActivity.followUser` / `unfollowUser` (최상위 확장 함수)
  → 호출자 `UActivity` / `UserActivityV3` / `FragmentIllust` / `ArtworkSectionRenderers` / `IllustSeriesFeed` / `RequestPlanDetailFragment`
  함께 기존에 하드코딩되어 있던 `delay(500L)`을 제거함(서버 DB 반영을 기다렸다 UI를 새로고침하던 코드로, 낙관적 업데이트 후에는 순수한 헛대기임).

**마이그레이션 완료** (legacy RxJava 쓰기 경로, 현재는 모두 `PixivActions`의 얇은 래퍼):

- `PixivOperate.postLike` (호출 지점 12곳, feeds 카드 하트 `IllustFeedFragment` 포함 — 연타 다발 구역)
- `PixivOperate.postFollowUser` / `postUnFollowUser`
- `SelectTagFeedFragment.submitStar` (태그별 북마크) —— 태그 포함 여부와 무관하게 **동일한** `bookmark/add` 엔드포인트를 치며 누적이 아니라 덮어쓰기이므로 같은 `dedupeKey`를 공유합니다. 태그는 payload를 따라갑니다(`BookmarkPayload.tags`, 추가 필드이므로 기존 행 역직렬화 시 `null`이 되어 자연스럽게 태그 없는 분기로 떨어짐). 함께 수정한 사항: 이전에는 `LIKED_*` 브로드캐스트만 보내고 ObjectPool에 쓰지 않아 태그별 북마크 후 풀을 읽어 렌더링하는 V3 상세 페이지의 하트가 여전히 회색이었습니다.
- `PixivOperate.postLikeNovel(Novel, String, View)`는 **삭제됨** (저장소 전체에 호출자가 없으며 남겨 두면 다음 사람에게 큐를 우회하는 손쉬운 진입점만 제공할 뿐임).

**미마이그레이션**:

1. `WidgetBookmarkWorker.kt:38` (CoroutineWorker 내부의 `blockingFirst()`, 실패 시 명시적으로 재시도 안 함). ObjectPool에 쓰지도 않고 브로드캐스트도 보내지 않으며 큐와 병렬로 동작하므로 —— 「앱 내 북마크 해제(큐 진입, 쿨다운 중) → 위젯 북마크(직접 전송)」 시 서버에는 반대 순서로 반영됩니다.

**인지하고 있으나 이번에는 건드리지 않은 아키텍처 균열**: 북마크 상태는 현재 세 가지 진실의 원천(`IllustsBean.is_bookmarked` 가변 공유 인스턴스 / `Illust.is_bookmarked` 불변 / ObjectPool 내부의 gson merge로 생성된 세 번째 클론)이 존재하며, legacy 흐름은 `LIKED_ILLUST` 브로드캐스트를 보내는 반면 V3 suspend 흐름은 ObjectPool에만 씁니다. 이번에는 diff가 동작을 보존하도록 의도적으로 각 경로의 기존 업데이트 의미를 그대로 유지하고 「요청 전송」 단계만 큐 등록으로 교체했습니다. 브로드캐스트 통합은 별도의 단계입니다.

---

## 7. 추후 고려 사항

- **WorkManager 폴백**: 현재 consumer는 앱 프로세스가 살아 있을 때만 실행되며 큐는 다음 실행 시 이어집니다. 「앱을 강제 종료해도 보완 전송」하게 하려면 네트워크 제약 조건을 건 `OneTimeWorkRequest`를 추가할 수 있습니다. 두 소비자가 동시에 실행되면 안 되므로 프로세스 수준 Mutex가 필요합니다(본 앱은 멀티 프로세스를 선언하지 않아 Worker와 메인 루프가 같은 프로세스이므로 Mutex 하나로 충분함).
- **큐 시각화**: 모듈 측 `state` / `failedCount()` / `retryAllFailed()`는 모두 갖춰져 있으나 app 측에 이를 쓰는 화면이 아직 없으므로 `PixivActionQueue`가 외부로 노출하지 않았습니다(노출해도 데드 코드가 됨). 실제로 디버그 페이지를 만들 때 추가하면 되며, 그때는 4.5의 「피드백 완료 시 즉시 삭제」를 실패 행 보존으로 바꿔야 합니다.
- **`EventReporter`의 본 모듈 재사용**: `EventReporter`의 `queue`는 순수 메모리 `ArrayDeque`(`EventReporter.kt:97`)여서 프로세스가 죽으면 미전송 이벤트가 유실됩니다 —— 바로 이 모듈이 해결하고자 하는 문제입니다.
- **소유자 없는 행과 오래된 행 정리**: 로그아웃 기간 중 등록된 행의 `owner`는 `"0"`으로 기록되며, 이전 계정의 행도 마찬가지여서 실행되지도 않고 `clearFailed(owner)`로 정리되지도 않습니다. 또한 큐에 유효기간이 없어 반년 전에 쌓인 PENDING이 사용자가 다시 로그인하면 그대로 전송됩니다. `ActionEntity.createdAt`은 이미 DB에 저장되어 있지만 이를 읽는 쿼리가 없으므로, 시작 시점에 `createdAt` 기준의 정리 작업을 한 번 추가하면 됩니다.
- **네트워크 단절 판정 fail-open**: `NetworkMonitor.isConnected`가 `SecurityException`(일부 OEM ROM) 발생 시 `true`를 반환합니다. 그런 기기에서는 실제로 네트워크가 끊겼는데도 「온라인 IOException」으로 판정되어 재시도 예산을 소모하고 7.5분 뒤 최종 실패 및 롤백으로 전환되는데, 이는 바로 `countsAsAttempt`가 피하려던 상황입니다.
