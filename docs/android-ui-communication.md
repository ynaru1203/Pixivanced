# 범용 Kotlin 통신 시스템

1차 구현 완료: `:communication` 순수 Kotlin/JVM 코어, `app` 내 라이프사이클 확장,
그리고 app의 `ServicesProvider.communicationScope` 연동까지 완료되었습니다. 코어는 Android, Room, OkHttp
또는 비즈니스 모델에 의존하지 않습니다. 영속성 Inbox는 추후 확장 영역이며, 현재는 프로세스 간 재전송 및 처리 확인을 제공하지 않습니다.

## 1. 세 가지 통신 시맨틱

| 기능 | 역할 | 지연 구독(Late subscribe) |
|---|---|---|
| `EventTopic<E>` | 다운로드 완료 알림, 북마크 작업 통지 등 "무슨 일이 일어났는지" 브로드캐스트 | 과거 이력 재전송 안 함 |
| `StateSource<K, S>` / `StateTopic<K, S>` | "이 객체가 지금 어떤 상태인지" 관찰 | 해당 key의 현재 스냅샷 수신 |
| DurableInbox (미구현) | 반드시 최종 처리되어야 하는 메시지, claim, ack, 재시도 | 영속 저장소에서 재전송 |

이벤트와 상태는 각자의 용도가 있습니다. 다운로드 완료 이벤트는 포그라운드 알림에 사용하고, 버튼은 다운로드 상태를 관찰합니다. 페이지가
완료 이벤트를 놓치더라도 Repository / StateSource에서 올바른 버튼 상태를 복구할 수 있습니다. 북마크, 로그인, 연결 상태, 캐시
등의 도메인도 동일한 기본 인터페이스를 사용하며 메시지 및 상태 타입은 각자 정의합니다.

```mermaid
flowchart LR
    Root[Application / Session 조합 루트] --> Scope[CommunicationScope]
    Scope --> Topic[타입화된 Topic]
    Topic --> Publisher[발행 / 쓰기 권한]
    Topic --> Source[구독 / 읽기 권한]
    Producer[비즈니스 class] --> Publisher
    Source --> VM[ViewModel]
    VM -->|uiState| UI[Fragment / Activity]
    Source -->|포그라운드 일시 알림| UI
```

## 2. 모듈 및 진입점

- [communication](../communication/src/main/kotlin/ceui/pixiv/communication): API, 스코프, 이벤트 메일박스, key별 상태 저장소.
- [LifecycleSubscriptions](../app/src/main/java/ceui/pixiv/communication/android/LifecycleSubscriptions.kt): `collectIn` 확장 함수.
- [ServicesProvider](../app/src/main/java/ceui/pixiv/services/ServiceProvider.kt): app의 프로세스 컨테이너 접근 진입점, 인스턴스는 `Shaft`가 보유.
- [다운로드 비즈니스 연동 설계](download-state-integration.md): 다운로드 도메인의 추후 마이그레이션 설계; 기존 다운로드 브로드캐스트 및 폴링은 아직 마이그레이션되지 않음.

actionqueue의 의존성 격리 및 일반 주입 가능 클래스 설계와 websocket의 읽기/쓰기 인터페이스 분리, 종료,
백프레셔 및 구 세션 방어 구조를 참고했습니다. 각 비즈니스는 조합 루트에서 서로 다른 topic을 생성하므로, 앱 전체의 거대한 이벤트 enum을 유지할 필요가 없습니다.

## 3. 한 번 생성하고 권한별로 주입

```kotlin
import ceui.pixiv.communication.*

sealed interface DownloadNotice {
    data class Completed(val artworkId: Long, val page: Int) : DownloadNotice
}

// 각 Fragment마다 새로 만들지 말고 비즈니스 조합 루트에서 한 번만 생성합니다.
val topic = communicationScope.eventTopic<DownloadNotice>(
    EventTopicConfig(
        debugName = "download-notices",
        bufferCapacity = 64,
        maxSubscribers = 32,
        overflow = OverflowPolicy.RejectNew,
    ),
)

// 실행 클래스는 발행 권한만, 소비자는 읽기 권한만 가져갑니다.
val publisher: EventPublisher<DownloadNotice> = topic.publisher
val source: EventSource<DownloadNotice> = topic.source
```

Topic 인스턴스 자체가 식별자입니다. `debugName`은 진단 전용이며 이름이 같은 topic이라도 병합되지 않습니다. 문자열 주소 지정,
리플렉션 등록 또는 전역 `Any` 강제 캐스팅을 사용하지 않습니다. 상태는 타입이 지정된 key로 라우팅되며, 이벤트의 객체별 필터링은 비즈니스 측에서
`source.events.filter { ... }`를 파생해 사용할 수 있습니다. 작품마다 영구적인 topic을 생성하지 마세요.

app에서는 기존 `Context.appServices().communicationScope`를 사용해 조합 루트 컨테이너를 가져옵니다. 로그인 모듈에서
세션 격리가 필요할 때는 자체 `CommunicationScope()`를 생성해 로그아웃 시 `close()`하며, 이전 세션의 발행 핸들은
다음 세션의 새 topic에 쓸 수 없습니다. 코어 서비스에는 Kotlin `object` 전역 가변 상태가 없습니다.

## 4. 발행과 백프레셔

```kotlin
when (publisher.tryPublish(DownloadNotice.Completed(42, 0))) {
    PublishResult.Accepted -> Unit
    PublishResult.RejectedFull -> recordDroppedForegroundHint()
    PublishResult.Closed -> Unit // 소속 세션이 이미 종료됨
}
```

`recordDroppedForegroundHint`는 비즈니스 측 진단 예시입니다. 유실이 허용되는 알림 하나를 놓쳤다고 해서 이미 커밋된 파일을
롤백해서는 안 되며, "완료 후 반드시 실행되어야 하는" 처리는 영속성 작업으로 제출해야 합니다.

| 정책 | `publish` | `tryPublish` |
|---|---|---|
| Suspend | 용량 부족 시 일시 중단(suspend), 취소 가능 | 용량 부족 시 `RejectedFull` 반환 |
| RejectNew | 용량 부족 시 `RejectedFull` 반환 | 좌동 |

구독자마다 용량이 제한된 메일박스를 가집니다. 한 번의 발행 시 동일한 임계 영역 내에서 모든 메일박스를 검사한 뒤 일괄 큐잉합니다.
어느 하나라도 가득 차면 전체 발행을 거부하므로 일부 구독자만 받고 일부는 못 받는 일이 발생하지 않습니다. 메모리 상한은 대략
`maxSubscribers × (bufferCapacity + 처리 중인 이벤트 1개)` 개의 메시지 참조입니다.

기본 용량은 64, 최대 구독자는 64이며 두 값 모두 명시적으로 양수여야 합니다. 발행을 대기하는 코루틴은 호출자가 관리하며, 코어는
콜백마다 백그라운드 코루틴을 생성하지 않습니다. 진단용 `Publication`은 최종 발행 결과만 보고하며 대기 재시도를 매번
실패로 치지 않습니다. 동시 진단 콜백은 순서가 섞일 수 있으며 구독 수 카운트는 진단용 스냅샷일 뿐 전달 확인으로 사용할 수 없습니다.

`Accepted`는 수용되었음을 의미할 뿐 이미 수신/처리되었음을 뜻하지 않습니다. 구독자가 없을 때도 `Accepted`가 되지만 이벤트는 저장되지 않습니다.
취소와 수용 사이에 경합이 발생할 수 있으므로 비멱등 작업을 맹목적으로 재시도해서는 안 됩니다. 동시 생산자는 실제 수용 순서대로 정렬되며, 단일 코루틴의 순차
발행은 순서를 보장합니다. 모든 활성 소비자는 동일한 수용 순서로 읽으며, 서로 다른 topic 간에는 전역 순서를 보장하지 않습니다.

`tryPublish`는 일시 중단되지 않으며 메일박스 용량을 기다리지 않습니다. 소비자는 자신의 코루틴 컨텍스트를 따르므로 `Unconfined` / `immediate`
디스패처는 알림 스레드에서 동기적으로 실행될 수 있습니다. 코어는 절대로 메일박스 락을 잡은 상태에서 handler를 실행하지 않으며, 시간이 오래 걸리는 소비는 호출자가
적절한 dispatcher로 넘겨야 합니다. 서로 다른 topic의 락, 용량 및 구독은 상호 독립적입니다.

이는 `SharedFlow`를 직접 쓰는 것에 비해 원자적 브로드캐스트 수용, 용량 거부, 닫을 수 있는 구독 기능을 더한 것이며, 일시적 이벤트의
비신뢰성(과거 이력 재전송 불가) 시맨틱을 바꾸지는 않습니다. [SharedFlow 공식 계약](https://kotlinlang.org/api/kotlinx.coroutines/kotlinx-coroutines-core/kotlinx.coroutines.flow/-shared-flow/)

## 5. key별 상태

```kotlin
val downloads = communicationScope.stateTopic<Long, DownloadStatus>(
    StateTopicConfig(debugName = "download-state", maxKeys = 1_024),
)

// DownloadStatus는 다운로드 도메인에서 정의한 불변 타입이며, 코어는 그 멤버를 알지 못합니다.
downloads.writer.set(42L, DownloadStatus.Available)

// ViewModel / Repository는 이 Flow를 조합해 화면의 uiState로 변환할 수 있습니다.
val state = downloads.source.observe(42L)
```

`StateEntry.Unknown`은 현재 값이 없음을 의미하며, `StateEntry.Value<S>`는 도메인 상태를 담습니다. `Unknown`은
미다운로드, 미로그인 또는 조회 실패와 같지 않습니다. 오류, 로딩 중, 부분 완료 등은 `S`가 직접 표현해야 합니다.

`set / update / remove`는 동일 key에 대해 원자적으로 실행되며, `update`의 transform은 짧고 순수해야 하며
topic에 재진입할 수 없습니다. 값과 key는 불변이어야 하며 안정적인 `equals`/`hashCode`를 가져야 합니다. transform에서 예외가 발생하면
새 상태를 커밋하지 않으며, 새 값을 넣을 공간을 확보하기 위해 다른 캐시 항목을 축출하지도 않습니다. 연관된 필드의 일관성이 필요하면 같은 `S` 안에
함께 두어야 하며, 코어는 key 간, topic 간 또는 데이터베이스 트랜잭션을 보장하지 않습니다.

상태는 `equals` 기준으로 중복이 제거되며 중간 값은 건너뛸 수 있습니다. `remove`는 현재 값을 `Unknown`으로 설정하지만 기존 구독은
동일 key의 후속 쓰기를 계속 받을 수 있습니다. `remove` 직후 `set`을 호출하면 `Unknown` 상태가 병합(conflate)될 수도 있습니다. [StateFlow 시맨틱](https://kotlinlang.org/api/kotlinx.coroutines/kotlinx-coroutines-core/kotlinx.coroutines.flow/-state-flow/)

`StateTopicConfig`의 기본값은 최대 1,024개 key, 256개 동시 구독이며 동일 key에 대한 두 개의 구독도 2회로 계산됩니다.
용량 부족 시 쓰기는 `REJECTED_CAPACITY`를 반환하고, 관찰(observe)은 `SubscriptionCapacityException`을 던집니다. 기존 구독이 해제되면
다시 구독할 수 있습니다. "빈 key를 무한히 생성"하는 경로는 존재하지 않습니다.

보존 정책:

- `StateRetention.Retain`: 기본값. 권위 있는 프로세스 내 상태를 조용히 축출하지 않으며 용량 부족 시 명확히 거부합니다.
- `StateRetention.Cache(idleTtlMillis)`: 재구성 가능한 프로젝션 전용. 관찰되지 않는 key는 용량 부족 시 LRU로
  축출되며, TTL은 접근 시 검사합니다. 마지막 구독자가 떠나거나 구독이 없는 상태에서 쓰기가 발생하면 유휴 시작 시점이 갱신됩니다.
  TTL=0인 key는 구독이 없는 구간을 넘어 유지되지 않으며, 활성 key는 절대 축출되지 않습니다.

TTL은 주입 가능한 단조 시계(monotonic clock)를 사용하며, 만료는 지연 정리(lazy cleanup)를 사용하므로 백그라운드 청소 Job이 없습니다. 실제 메모리는 여전히 `maxKeys`로 제한됩니다.
만료 후 관찰 시 `Unknown`을 받으며, 재로딩은 도메인 바인더가 담당합니다. 이력이 방대한 비즈니스는 데이터베이스 전체를 복사하지 말고
`StateSource<K, S>`를 직접 구현해 Repository Flow를 래핑하세요. 각 상태는 하나의 논리적
소유자만 가지며, 버전, attempt, 계정 귀속 등의 비즈니스 검증은 리듀서(reducer) 계층에서 처리합니다.

## 6. Fragment / Activity 라이프사이클

```kotlin
import ceui.pixiv.communication.android.collectIn

// Fragment.onViewCreated; 각 View 라이프사이클마다 한 번만 등록합니다.
source.collectIn(
    owner = viewLifecycleOwner,
    onError = { error -> Timber.e(error, "notification handler failed") },
) { notice ->
    renderForegroundNotice(notice)
}

// 영속적인 UI 상태도 동일한 얇은 확장 함수를 재사용할 수 있습니다.
viewModel.uiState.collectIn(
    owner = viewLifecycleOwner,
    onError = { error -> Timber.e(error, "state collection failed") },
) { state -> render(state) }
```

예시의 `render` 함수는 페이지에서 구현합니다. Activity는 자기 자신을, Fragment는 `viewLifecycleOwner`를 전달합니다.
기본값은 `STARTED`이며 `RESUMED`를 지정해 현재 ViewPager 페이지로 제한할 수 있고, `CREATED`/`INITIALIZED`는 허용하지 않습니다.
내부적으로 Main에서 handler를 실행하고 `repeatOnLifecycle`로 관찰을 관리하며, 업스트림에 별도 buffer를 추가하지 않습니다.
상태 생산은 `Repository → ViewModel → uiState` 방향을 유지하는 것을 권장합니다. [Android 아키텍처 권장 사항](https://developer.android.com/topic/architecture/views/recommendations-views)

가시 상태를 벗어나면 이번 라운드의 관찰과 일시 중단된 handler가 취소되며, 복귀 후 다시 구독합니다. View가 파괴되면 전체 Job이 취소됩니다.
일시적 이벤트는 재전송되지 않으며, 상태는 현재 스냅샷을 다시 읽습니다. 반환된 Job을 통해 조기 취소할 수 있으며 다른 구독에는 영향을 주지 않습니다.
동일한 알림을 앱 전체에서 한 번만 표시하고 싶다면 유일한 알림 presenter를 두어야 하며, 코어는 소비 페이지를 추측하지 않습니다.

오류 정책의 기본값은 `SubscriberErrorPolicy.Stop`입니다. 예외를 보고하고 해당 구독을 영구 종료하므로 다음 `STARTED` 시에도
오류가 난 handler를 재시도하지 않습니다. 명시적으로 `ContinueAndReport`를 선택하면 보고 후 해당 항목만 건너뜁니다.
업스트림 Flow에서 오류가 발생하면 항상 보고 후 종료하며 부수 효과가 있는 Flow를 임의로 재시작하지 않습니다. 취소 예외는 일반 실패로 취급하지 않습니다.
handler가 능동적으로 던진 취소는 해당 구독을 종료하고, 라이프사이클 STOP으로 인한 취소는 다음 가시 상태 진입 시 복구됩니다.

## 7. 종료, 스레드 및 진단

컨테이너 생성 시 IO를 수행하지 않으며 Job이나 스레드를 만들지 않습니다. 발행, 읽기, 깨우기는 호출자의 코루틴이 구동합니다. 모든 메모리 변경은
스레드 안전한 임계 영역 내에서 완료되며, 깨우기(wakeup)와 진단은 모두 락 밖에서 수행됩니다. 읽기 전용 `source`와 `writer`/`publisher`는 서로 다른
객체이므로 사용 측에서 `source`를 다운캐스팅해 쓰기 권한을 얻을 수 없습니다.

`CommunicationScope.close()`는 멱등입니다. 대기 중인 데이터를 버리고, 상태를 비우며, 용량을 기다리던 발행자와
유휴 구독자를 깨웁니다. 이후 새 발행은 `Closed`를 반환하고, 새 상태 쓰기는 `CLOSED`를 반환하며, 새 topic 생성은 `ScopeClosedException`을 던집니다.
종료 후 `source` 수집은 즉시 종료됩니다.

이미 큐에서 꺼내져 handler에 진입한 메시지는 처리 중인(in-flight) 작업이므로 종료 시 호출자의 Job을 강제로 취소하지 않으며, handler가
반환한 후 수집이 종료됩니다. 처리 중인 작업을 즉시 중단해야 한다면 `collectIn`이 반환한 Job을 취소하거나 페이지가 가시 상태를 벗어나게 하세요.
종료와 수용 사이에 경합이 발생할 수 있으므로 `Accepted`된 대기 메시지도 종료에 의해 버려질 수 있으며, flush/ack 보장은 없습니다.

기본적으로 최대 128개의 topic을 생성할 수 있습니다. 동적 비즈니스 흐름은 프로세스 컨테이너에서 topic을 계속 생성하지 말고
자체적인 단명 컨테이너를 만들어 종료 시 닫아야 합니다. 생성자에서 `CommunicationObserver`와 `MonotonicClock`을 주입할 수 있어
테스트 시 전역 reset이나 정적 mocking 없이 여러 실제 인스턴스를 직접 생성할 수 있습니다.

진단 정보에는 topic 이름, 발행 결과, 구독 수 또는 종료 정보만 포함되며 payload는 포함되지 않습니다. 진단 `Exception`은 이미 커밋된 결과를
바꾸지 않으며 JVM 치명적 `Error`는 삼키지 않습니다. 구독자의 일반 예외는 자체 스코프에서 처리하며, Android 확장은
이를 격리하고 보고합니다. 코어 Flow의 호출자 역시 구조적 동시성과 오류 처리 규약을 준수해야 합니다.

## 8. 검증 및 향후 경계

```bash
./gradlew :communication:test :app:testGithubDebugUnitTest \
  :app:compileGithubDebugKotlin :app:compileGithubDebugJavaWithJavac
```

테스트는 다중 구독자, 지연 구독, 브로드캐스트 원자적 거부, 백프레셔/취소, 동시성 순서, 종료 경합, 원자적 상태 갱신,
LRU/TTL/용량, `remove` 후 기존 구독 유지, 그리고 Android View 파괴, 재생성, 예외 격리 및 취소를 커버합니다.
실제 멀티스레드 부하 테스트와 가상 시간 테스트를 포함하며, `sleep`으로 메시지 도달 여부를 추측하지 않습니다.

1차 버전에는 `DurableInbox`, RPC, 프로세스 간 전송, 백그라운드 작업 스케줄링 또는 영속적 상태 복구가 없습니다. 신뢰성 있는
메시지 요구사항이 추가된다면 Inbox는 최소한 `messageId`, 컨슈머 그룹, owner, `schemaVersion`, claim/ack/nack,
리스(lease) 및 멱등 소비가 필요하며, 비즈니스 쓰기와 메시지 append는 트랜잭션 outbox 또는 동등한 방식으로 크래시 윈도우를 처리해야 합니다.
임시 `EventTopic`의 `replay`를 늘려 신뢰성 있는 메시지 큐처럼 사용해서는 안 됩니다.
