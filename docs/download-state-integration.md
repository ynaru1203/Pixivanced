# 통신 시스템 적용 예시: 다운로드 상태 기반 UI

상태: 설계 제안, 미구현. 저장소 `1f1a264cd` 기준; 공식 자료 대조일: 2026-09-06.

본 문서는 [공용 통신 시스템](android-ui-communication.md)의 다운로드 비즈니스 적용 예시이며, 공용 시스템의 모듈 경계를 정의하지 않습니다.
다운로드 도메인은 **Repository + Flow + ViewModel + 생명주기 인식 렌더링**을 채택합니다.
다운로드 엔진이 비즈니스 결과를 커밋하고, Fragment / Activity가 현재 상태를 관찰합니다. 본 요구 사항에서 “완료 후 다시 다운로드로 변경”은
지속적으로 조회 가능한 상태 규칙이므로, 페이지가 특정 완료 알림을 딱 맞춰 받아야만 올바르게 표시되는 구조여서는 안 됩니다.

본 문서는 동일 프로세스 내 통신을 다룹니다. 백그라운드 작업 스케줄링이나 프로세스 간 메시지 전송을 담당하지 않으며, 프로세스 사망 후에도 다운로드가 계속 실행된다고 보장하지 않습니다.
설계 속 타입과 코드는 인터페이스 초안이며 아직 Gradle이나 프로덕션 소스 코드에 추가되지 않았습니다.

## 1. 저장소 현황 및 해결할 문제

| 코드 | 확인된 동작 | 설계 제약 |
|---|---|---|
| `ArtworkV3ViewModel.startProgressPolling()` | 300ms마다 Manager를 읽어 현재 작품이 큐에 없으면 Done으로 설정 | 큐에서 사라졌다는 사실이 결과물 성공의 증거가 될 수 없음; 작업 종료 시 명확한 결과 필요 |
| `ArtworkV3ViewModel.triggerDownloadedCheck()` | `Common.isIllustDownloaded`와 기록 존재 판단을 합치고 Boolean으로 캐시 | 초기 미확인, 부분 완료, 기록 무효를 모두 Boolean으로 뭉갤 수 없음 |
| `ArtworkV3Fragment.setupNavBar()` | 전역 `DOWNLOAD_FINISH` 수신기를 등록한 뒤 새로고침 트리거 | 대상별 구독으로 변경해 무관한 작품 깨우기 및 페이지 연결 감소 |
| `Manager.startDownloadChain()` 성공 콜백 | 큐 제거 예약 → 기록 작성 → `finishWrite()` 시도 순; 커밋 실패가 기록된 뒤에도 마무리 진행 | 새 상태는 결과물의 실제 커밋 결과를 기준으로 삼아야 하며, 실패 시 작업을 종료할 수 있는 능력도 유지해야 함 |
| `UgoiraDownloadRecord.record()` | 결과물 완료 후 기록; 상위에서 이미 커밋된 결과물을 오인해 삭제하지 않도록 예외를 던지지 않기로 약속 | ZIP / 다운로드 바이트 종료가 GIF / MP4 결과물 완료를 뜻하지 않음; 인덱스 실패 시 파일 abort로 빠져서는 안 됨 |
| `ManagerReactive` | 무효화 신호와 Flow가 이미 존재; 내용 스냅샷은 가변 DownloadItem의 얕은 복사본 | 어댑팅 진입점 재사용; 외부 발행 전 반드시 일관된 불변 스냅샷 구축 필요 |
| `DownloadDao` / `RecordedPageProbe` | 작품 및 페이지 번호 인덱스, 동일 페이지 다중 후보 및 파일 읽기 가능 여부 탐색 보유 | 인덱스 조회, 구 데이터 백필 호환 및 파일 검증 유지 |
| `ServicesProvider` | Application이 생성하며 일반 서비스 클래스를 보유; 생성자 비용 저렴 | 기존 컨테이너에 서비스 등록 후 생성자를 통해 ViewModel에 주입 |

`DoneListV3Fragment` 상단 주석에는 여전히 Room Flow라고 적혀 있으나 실제 `runDoneListFlow()`는
`ManagerReactive.doneTableInvalidations`를 사용합니다. 설계는 실행 코드를 기준으로 합니다.

`ManagerReactive`와 action queue 문서에는 Room 고빈도 쓰기 환경에서의 무효화 알림 이상 이력이 기록되어 있습니다.
이번에 재현되지는 않았으나 이를 Room의 보편적 결함으로 일반화해서도 안 되고 기존 폴백을 바로 삭제해서도 안 됩니다.

## 2. 세 가지 통신 유형별 명확한 계약

| 의미 | API | 전달 요구 사항 |
|---|---|---|
| 명령: 다운로드, 취소, 재시도 | `suspend` 메서드와 타입이 지정된 반환 결과 | 호출자가 수락 여부를 알 수 있음; 영속화가 필요한 명령은 커밋 후에만 Accepted 반환 |
| 상태: 파일 가용성, 대기, 진행률, 실패 | Repository가 `Flow<Snapshot>` 노출; 페이지 VM이 `StateFlow<UiState>` 노출 | 새 구독자가 현재 값을 복원 가능; 중간 진행률 건너뛰기 허용; 여러 페이지가 독립적으로 관찰 |
| 유실 가능한 관측 정보: 디버그, 비핵심 안내 | 도메인별 선택적 `SharedFlow<Notice>` | best-effort, replay 및 오버플로 정책 명시; 핵심 비즈니스 커밋에 사용 금지 |

최종적으로 반드시 실행되어야 하는 부수 효과는 영속 큐에 넣고 멱등성, 재시도, 필요한 확인 메커니즘을 결합합니다.
일반 `SharedFlow` / `Channel`은 프로세스 재시작을 넘는 신뢰성 있는 전달이나 exactly-once를 제공하지 않습니다.
구독자가 없을 때 `SharedFlow`의 추가 버퍼는 미래의 페이지를 위해 메시지를 보관해 주지 않으며, `replay=1`이 보관하는 것도
가장 최근 알림 1건뿐이라 모든 작품의 다운로드 상태를 대표할 수 없습니다. [SharedFlow 공식 계약](https://kotlinlang.org/api/kotlinx.coroutines/kotlinx-coroutines-core/kotlinx.coroutines.flow/-shared-flow/)

`AppEventBus<Any>`, 문자열 topic, 리플렉션 디스패치 또는 아무나 `post()`할 수 있는 전역 이벤트 센터는 도입하지 않습니다.
비즈니스 간에는 위 통신 규약을 재사용하되 각 도메인은 자체 타입을 유지합니다. Fragment Result / Activity Result는
페이지 결과 및 권한 반환에 적합하며, 수명이 긴 다운로드 서비스는 Repository를 통해 페이지와 통신합니다.

## 3. 모듈 및 의존성 방향

```mermaid
flowchart LR
    UI[Fragment / Activity] -->|메서드 호출| VM[ViewModel]
    VM -->|enqueue / cancel| Commands[DownloadCommands]
    Commands --> Engine[기존 Manager / 일괄 다운로드 / 우고이라 파이프라인]
    Engine -->|명확한 작업 결과| Writer[다운로드 결과 기록기]
    Writer --> Data[결과물 기록 및 파일 저장소]
    Data --> Repo[DownloadStateRepository]
    Engine -->|불변 실행 스냅샷| Repo
    Repo -->|Flow of DownloadSnapshot| VM
    VM -->|StateFlow of UI state| UI
```

공용 메커니즘은 `:communication`에 두고, 아래의 다운로드 타입과 순수 상태 리듀서는 app의 다운로드 도메인 패키지에 두며
추후 다운로드 도메인 전체를 모듈화할 때 이동합니다. 이 예시만을 위해 별도 Gradle module을 추가하지는 않습니다:

```text
app/.../download/state/domain/
  api/       DownloadStateSource, DownloadCommands, DownloadSelection
  model/     DownloadSnapshot, LocalAvailability, TransferState, AttemptId
  internal/  상태 리듀스 및 선택 범위 집계 (순수 함수)
  test/      상태, 동시 결과 및 범위 집계의 계약 테스트

app/.../download/state/
  DefaultDownloadStateRepository.kt  실행 상태, 결과물 기록, 파일 검증 조합
  LegacyDownloadEngineAdapter.kt     Manager 및 ManagerReactive 어댑팅
  DownloadRecordStore.kt             기존 Room 테이블의 프로젝션 및 쓰기 어댑팅
  DownloadArtifactVerifier.kt        MediaStore / SAF 파일 검증
  DownloadResultWriter.kt            다운로드 실행 주체가 사용하는 결과 기록기
```

공용 통신 모듈은 Pixiv API 모델, Activity, Room, OkHttp를 참조하지 않습니다. UI와 구체 엔진은 다운로드 도메인 계약에 의존합니다.
`Downloads`는 파일 계획 및 저장소 파사드 역할을 유지하고, 다운로드 성공의 비즈니스 의미는 결과 기록기에 둡니다.
`ServicesProvider`에 서비스 접근 포트를 추가하고 Application이 구현 인스턴스 1개를 생성하며, ViewModelFactory가
읽기 전용 상태 소스와 명령 인터페이스를 주입합니다. 핵심 서비스는 일반 class를 사용하므로 이를 위해 새 DI 프레임워크를 도입할 필요가 없습니다.

이는 actionqueue의 저장/실행 어댑터 경계와 websocket의 읽기 전용 상태 인터페이스 및 구 콜백 방어 패턴을 그대로 따릅니다.
영속화는 다운로드 도메인의 기존 데이터베이스를 계속 사용하며 통신을 위해 “다운로드 완료 데이터베이스”를 하나 더 만들지 않습니다.

## 4. 먼저 “다운로드 완료”의 비즈니스 범위 정의

화면은 `DownloadSelection`을 구독하며, 최소한 작품 타입, 작품 ID 및 대상 페이지 집합을 포함합니다.
전체 작품 버튼은 모든 대상 페이지가 사용 가능해야 하고, 단일 페이지 버튼은 해당 페이지만 사용 가능하면 됩니다. 같은 숫자의 소설 ID와 일러스트 ID는
반드시 구분해야 합니다. 페이지 집합은 큐 등록 시점에 동결되며 다운로드 도중에 가변 작품 객체로부터 다시 도출해서는 안 됩니다.

결과물에는 표현 형식도 있습니다: 정지 이미지, GIF, MP4; ZIP 캐시는 전달 가능한 우고이라 결과물에 속하지 않습니다. 향후 해상도/포맷을 정밀하게 구분해야 할 때는
타입이 지정된 artifact variant를 사용합니다. 기존 기록으로 증명할 수 없는 해상도는 미확인으로 표기하며,
현재 설정으로부터 과거 파일의 포맷이나 화질을 역추론해서는 안 됩니다.

초기 채택 제품 의미: 전체 작품의 모든 대상 페이지에 사용 가능한 결과물이 존재하면 “다시 다운로드”를 표시하고, 일부 페이지만 완료되었으면
“이어서 다운로드”를 표시합니다. 목록 배지가 계속 “어느 한 페이지라도 다운로드한 적 있음”을 표현하려면 독립된 프로젝션을 통해 해당 의미를 유지합니다.
이 의미는 현재의 “기록이 1개라도 있으면 Done”보다 엄격하므로 명확한 제품 동작 변경 사항으로 검수해야 합니다.

“다시 다운로드” 명령 역시 실제로 재다운로드를 요청해야 합니다: 명시적 `ForceRedownload`로 기존 기록의 Skip 판단을 우회하고
지정된 안전 교체/다른 이름으로 저장 전략을 적용하며, “이어서 다운로드”는 누락된 페이지만 보충합니다. 버튼 문구만 바꾸고 다시
Skip 정책에 의해 건너뛰어지면 요구 사항을 충족하지 못합니다. 설정의 해상도 선택은 계속 유효합니다.

## 5. 로컬 가용성과 현재 작업 상태 분리

```kotlin
// 핵심 타입 초안; Selection / Request 등은 4절에 따라 검증된 값 객체로 구축.
interface DownloadStateSource {
    fun observe(selection: DownloadSelection): Flow<DownloadSnapshot>
    suspend fun refresh(selection: DownloadSelection)
}

interface DownloadCommands {
    suspend fun enqueue(request: DownloadRequest): EnqueueResult
    suspend fun cancel(attemptId: AttemptId): CancelResult
}

data class DownloadSnapshot(
    val local: LocalAvailability,
    val transfer: TransferState,
)

sealed interface LocalAvailability {
    data object Checking : LocalAvailability
    data object Missing : LocalAvailability
    data class Partial(val available: Int, val required: Int) : LocalAvailability
    data object Available : LocalAvailability
    data class Unavailable(val reason: AvailabilityProblem) : LocalAvailability
}

sealed interface TransferState {
    data object Idle : TransferState
    data class Queued(val id: AttemptId) : TransferState
    data class Running(val id: AttemptId, val percent: Int?) : TransferState
    data class Finalizing(val id: AttemptId) : TransferState
    data class Failed(val id: AttemptId, val reason: DownloadFailure) : TransferState
    data class Cancelled(val id: AttemptId) : TransferState
}
```

`Available`은 대상 범위에 사용 가능한 결과물이 갖추어졌음을 의미하며, `Idle`은 실행 중인 작업이 없다는 뜻일 뿐 성공을 뜻하지 않습니다.
초기값은 `Checking + Idle`이며 기본값을 “미다운로드”로 두어서는 안 됩니다. 읽기 실패 시에는 `Unavailable`로 진입하고
`catch { emit(false) }`를 쓰지 않습니다. IO/권한 오류는 도메인 원인으로 매핑하고 예외 본체는 진단 로그에 남기며, 코루틴
취소는 `CancellationException`을 계속 던집니다.

성공 후 상태는 보통 `Available + Idle`입니다. 다시 다운로드 실패는 `Available + Failed`가 될 수 있습니다:
이전 결과물은 여전히 사용 가능하며 이번 실패만 별도로 표시합니다. 백엔드 교체 과정에서 실제로 이전 결과물이 손상되었다면 반드시 재검증
결과에 따라 Partial / Missing으로 전환해야 하며 무조건 Available을 유지해서는 안 됩니다.

`Snapshot`에는 화면 문구, 리소스 ID, Activity 또는 DownloadItem을 저장하지 않습니다. 컬렉션은 방어적 복사가 필요하며
내부 원소도 불변 값이어야 합니다. Kotlin의 읽기 전용 `List` 타입 자체는 기저 컬렉션이 변경되지 않음을 보장하지 않습니다.

### 버튼 프로젝션 규칙 (순서대로)

| 조건 | 표시 | 클릭 |
|---|---|---|
| Queued | 다운로드 대기 중 | 중복 등록 금지, 취소는 독립 진입점 사용 |
| Running | 다운로드 중 / 퍼센트; 전체 크기 미상 시 불확정 진행률 표시 | 중복 등록 금지 |
| Finalizing | 저장 중 / 인코딩 중 | 중복 등록 금지 |
| Unavailable | 확인 실패 / 권한 필요 | 새로고침 또는 권한 부여 흐름 시작 |
| Available | 다시 다운로드 | ForceRedownload; 이번 시도가 실패했다면 실패 안내 추가 |
| Partial | 이어서 다운로드 | 누락된 페이지만 보충 |
| Missing + Failed / Cancelled | 다운로드 재시도 | 새 시도 생성 |
| Missing + Idle | 다운로드 | 정상 등록 |
| Checking | 확인 중 | 다운로드 조작 일시 보류 |

한 프레임의 Snapshot은 순수 함수를 통해 UI state로 프로젝션됩니다. 비동기 상태가 매 순간 파일 시스템과 완전히 일치할 수는 없으므로
명령 진입점에서는 여전히 권한, 중복 제거 및 파일 상태를 다시 검증해야 하며 버튼의 이전 판단을 신뢰해서는 안 됩니다.

## 6. 성공 경계, 동시성 및 복구 계약

**성공 순서:**

1. 네트워크 쓰기를 완료하고 필요한 변환을 수행; 이 시점에 Finalizing으로 갈 수는 있으나 Available로 갈 수는 없음.
2. 파일 backend의 `finishWrite()` / `onFinish()`가 성공해 최종 산출물을 사용 가능하게 만듦.
3. 결과물 기록을 작성한 뒤 해당 대상의 새 스냅샷을 발행; 전체 작품은 요구되는 모든 결과물을 포괄해야 함.
4. 작업을 명확한 최종 상태로 수렴; 진단 알림은 그 이후 최선을 다해 전송하며 이미 커밋된 파일에 영향을 주지 않음.

파일 시스템과 Room은 하나의 일반 데이터베이스 트랜잭션으로 원자적 커밋을 할 수 없습니다. 파일 커밋은 성공했으나 DB 쓰기가 실패한 경우
메모리에서는 “결과물 사용 가능, 인덱스 복구 대기”(영속 건강 상태 부가)로 표현할 수 있으며, `abort`를 호출해 결과물을 삭제해서는 안 됩니다.
재시작을 넘는 복구는 기존 stage manifest나 영속 journal을 활용/확장해야 합니다: 파일 쓰기 전에 대상과 attempt를 기록하고,
파일과 인덱스가 모두 커밋된 것을 확인한 뒤 정리하며, 시작 시 중간 상태를 대조해 멱등하게 복구합니다.
journal이 덮지 못한 legacy 경로는 파일 스캔을 통해서만 재구축할 수 있으며 상태 복구 가능을 선언할 수 없습니다.

일반 이미지의 기존 `insertDownload → finishWrite` 순서는 조정이 필요합니다. 조정 시
`QueueDownloadManager.awaitIllustSettled`도 함께 점검해야 합니다: 이 역시 큐에서 사라지는 것에 의존합니다. 명시적 정산 결과로 해당 의존성을 대체하여
실패 시에도 똑같이 정산되도록 해야 하며, 단순히 remove를 예외가 발생할 수 있는 끝부분으로 옮겨 큐 멈춤 현상을 다시 불러와서는 안 됩니다.
우고이라 인코딩 작업은 동일한 attempt를 연속해서 보유해야 하며, ZIP이 Manager 큐를 떠난 뒤에도 여전히 Finalizing 상태에 있어야 합니다.

**구 결과 오염 방지:** 매 요청은 안정적인 request ID를 지니며, 새 시도는 새로운 `AttemptId`를 사용합니다.
동일한 request ID를 중복 제출하면 기존 시도를 반환하고, 같은 대상의 활성 작업은 명확한 규칙에 따라 AlreadyRunning을 반환합니다.
이전 시도의 지연된 진행률/실패가 새 시도를 덮어써서는 안 되며 이는 websocket의 epoch 방어와 유사합니다.
이미 커밋된 이전 결과물은 기록에 따라 가용성 계산에 참여할 수 있으나 새 시도의 실행 상태를 수정할 수는 없습니다.
페이지가 겹치는 전체 작품/단일 페이지 작업은 artifact 계층에서 직렬화하거나 실행을 재사용하여 두 쓰기 주체가 동시에 같은 대상을 교체하는 것을 금지합니다.

진행률 콜백과 최종 상태 전이는 일관된 동기화 경계 내에서 불변 스냅샷을 업데이트하며, 임계 구역은 메모리만 처리하고 IO를 수행하지 않습니다.
`StateFlow`의 스레드 안전성이 “attempt 검사 → 여러 필드 업데이트 → DB 저장”의 자연스러운 원자성을 뜻하지는 않습니다.
파일 검증의 비동기 결과 역시 revision을 지닙니다: 그사이 재다운로드, 삭제 또는 설정 변경이 발생하면 이전 탐색 결과를 버리고 다시 조회합니다.

**부하 제어:** 진행률은 중간값을 병합할 수 있어 바이트를 읽을 때마다 DB에 기록하는 것을 피합니다. 명령, 실패, 커밋 결과는
`DROP_OLDEST`가 걸린 진행률 큐로 들어가서는 안 됩니다. 느린 페이지가 파일 커밋을 블로킹해서도 안 됩니다. actor가 필요할 때는 유한 큐와
명시적인 큐 등록 실패/중단 계약을 채택하며 매 콜백을 무제한 `launch` 하나로 바꾸지 않습니다.

**복구 경계:** 페이지 재생성 후에는 Repository에서 현재 스냅샷을 가져오고, 프로세스 재생성 후에는 결과물 기록, journal 및
기존 영속 다운로드 큐에서 재구축합니다. 남아 있는 Running은 엔진의 복구 전략에 따라 재예약하거나 중단 표시하며 절대로 계속
다운로드 중으로 표시해서는 안 됩니다. `StateFlow`는 프로세스 내 상태만 담당하며 다운로드의 지속 실행은 여전히 기존 엔진이 관리합니다.

로컬 파일이 현재 공유 저장소를 사용하는 동안은 억지로 계정 격리를 지어내지 않습니다. 작업이 계정 자격 증명을 사용한다면 actionqueue의
owner 제약을 따라 계정 변경 후 이전 작업이 새 계정 권한을 쓰는 일을 방지합니다. 추후 비공개 산출물이 생길 때만 artifact key에 owner를 추가합니다.

## 7. 데이터 관찰 및 생명주기

Room 관찰 가능 쿼리는 일반적인 구현 선택지입니다; 테이블 내 임의의 행이 업데이트되면 쿼리가 재실행될 수 있으므로 프로젝션 후 중복 제거가 필요합니다.
[Room 비동기 쿼리 문서](https://developer.android.com/training/data-storage/room/async-queries)

본 저장소는 초기 단계에서 `ManagerReactive`의 무효화 어댑팅을 유지하고 이를 Repository 내부에 캡슐화합니다. 무효화 신호는 단지
“현재 상태를 다시 가져오라”는 뜻이지 비즈니스 결과가 아닙니다. 사실은 기록/실행 상태에 저장되어 있으므로 최신 신호는 병합할 수 있습니다.
발행과 구독은 최초 스냅샷 조회와 리스너 등록 사이에 업데이트 유실 창이 없도록 보장해야 하며, 이미 초기화된 replay tick을 재사용할 수 있습니다.
관찰은 부수 효과가 없어야 하며 `collect` / `onStart` 안에서 다운로드를 시작해서는 안 됩니다.

완료, 삭제, 비우기, 가져오기, 이름 변경, 백필, 권한/저장소 설정 변경 시 모두 해당 대상을 무효화해야 합니다. 1차로
`pokeDoneTable`의 모든 쓰기 경로를 감사하고, 추후 대상 key를 실은 무효화로 점진 교체해 페이지마다 진행률이 바뀔 때 모든 페이지가 DB를 조회하지 않도록 합니다.
같은 대상의 여러 관찰자는 탐색을 공유하며 구독 종료 후 캐시 항목을 해제하고, 전역 활성 작업 테이블은 활성 작업만 유지해 모든 과거 작품을 무한정
축적하지 않습니다. 느린 파일 탐색은 주입된 IO dispatcher에서 실행하며 동시성을 제한합니다.

기록이 존재한다고 해서 파일이 읽기 가능한 것은 아닙니다. 대상별 재구독, 가시성 복구, 권한/설정 변경 시 검증을 실행하며, 외부 파일
관리자에서의 삭제는 Room을 자동으로 무효화하지 않습니다. 포그라운드 즉시 동기화는 backend가 지원할 때 `ContentObserver` /
파일 감시를 연결할 수 있으며, 그렇지 않으면 다음 refresh/가시성 복구 시점에만 발견됨을 명시합니다. 조회 오류와 확정적 미존재는 반드시 구분해야 하며,
기존 `RecordedPageProbe`가 오류를 `false`로 반환하던 “다운로드 건너뛰기 여부” 의미를 그대로 UI 진실 값으로 써서는 안 됩니다.

아래는 ViewModel 연결 예시입니다. `toButtonUiState`와 `DownloadButtonUiState`는 5절 규칙으로 구현합니다:

```kotlin
class DownloadButtonViewModel(
    private val selection: DownloadSelection,
    private val states: DownloadStateSource,
) : ViewModel() {
    val uiState = states.observe(selection)
        .map(::toButtonUiState)
        .stateIn(
            scope = viewModelScope,
            started = SharingStarted.WhileSubscribed(
                stopTimeoutMillis = 0,
                replayExpirationMillis = 0,
            ),
            initialValue = DownloadButtonUiState.Checking,
        )

    // 가시성 복구 시 외부 파일 검증 요청; Repository 내부에서 동일 대상의 동시 refresh 병합.
    fun refresh() {
        viewModelScope.launch { states.refresh(selection) }
    }
}
```

공식적으로는 보통 `WhileSubscribed(5_000)`을 권장합니다. 여기서는 ViewPager가 인접 페이지를 캐시하는 특성과 기존 탐색 비용을 고려해
0초 정지 및 replay 초기화를 선택하여, 다시 보일 때 먼저 `Checking`을 표시함으로써 이전의 “다시 다운로드”가 잠깐 보이는 현상을 피했습니다.
이는 본 프로젝트의 절충안이며, 일반 화면과 비용이 저렴한 상류에서는 5초 유예를 선택할 수 있습니다. [Android Views 아키텍처 권장 사항](https://developer.android.com/topic/architecture/views/recommendations-views)

```kotlin
// Fragment.onViewCreated: 일반 페이지는 STARTED 사용; 현재 상세 ViewPager는 필요에 따라 RESUMED 사용.
viewLifecycleOwner.lifecycleScope.launch {
    viewLifecycleOwner.repeatOnLifecycle(Lifecycle.State.RESUMED) {
        viewModel.refresh()
        viewModel.uiState.collect { state ->
            renderDownloadButton(state)
        }
    }
}
```

Activity는 자체 `lifecycleScope` / `repeatOnLifecycle(STARTED)`를 사용하고, Fragment는
`viewLifecycleOwner`를 사용해 바인딩 소멸 시 렌더링을 멈춥니다. 권한 부여 흐름은 UI의 Activity Result API로 처리하고
성공 후 명령을 다시 제출하며, 명령이 수락된 뒤에 `Queued`를 표시합니다. 기존 `triggerDownload(activity)`를 대체하여
ViewModel이 Activity 파라미터를 필요로 하지 않도록 합니다.
[생명주기 코루틴 문서](https://developer.android.com/topic/libraries/architecture/coroutines)

Repository의 예상 가능한 읽기/쓰기 실패는 상태/반환값으로 표현하고 `refresh` 후 복구를 지원해야 하며, 단순히
`stateIn` 앞에서 `catch { emit(error) }`로 상류를 영구 종료시켜 버려서는 안 됩니다. 예상치 못한 예외는 기록하고 복구 가능한
관찰 경로로 들어가야 합니다. 작업 실행 스코프는 페이지 구독과 독립적이어서 페이지 STOP이나 소멸 시 관찰만 취소됩니다.

## 8. 마이그레이션 순서 및 검수

1. `:communication`을 기반으로 다운로드 도메인 계약과 상태 리듀스를 구축하고, `ServicesProvider` 및 교체 가능한 저장소/엔진 어댑터를 연결.
2. 명확한 성공/실패/취소 및 결과물 커밋 경계를 보완하고 일반 이미지, 우고이라 및 일괄 대기 경로를 감사하며, attempt 방어 및 필요한 복구 기록을 구축. 이 단계가 완료되기 전에는 새 UI가 더 강한 성공 의미를 갖춘 척해서는 안 됨.
3. `ArtworkV3ViewModel`의 다운로드 부분을 상태 소스로 교체하고 권한 부여는 UI로 옮기며 해당 부분의 폴링, 새로고침 tick 및 Boolean 캐시를 삭제. Fragment에서는 다운로드 완료 브로드캐스트 구독을 제거하고 렌더링 계층이 버튼 및 접근성 문구를 담당.
4. 다른 Fragment / Activity와 목록 배지를 페이지별로 마이그레이션. 기존 브로드캐스트는 호환 출구를 통해 legacy 소비자에게 임시로 계속 보낼 수 있어 신구 페이지가 같은 사실 출처를 공유하며, 전체 마이그레이션 후 호환 출구를 제거.

프로덕션 구현은 반드시 아래 동작 테스트를 포함해야 하며, 본 설계 문서는 이 테스트들을 실행하지 않았습니다:

| 시나리오 | 반드시 성립해야 할 조건 |
|---|---|
| 완료 시 구독자 없음, 잠시 후 페이지 열기 | 영속 기록과 파일 상태로부터 다시 다운로드 도출 |
| 회전, 백그라운드 전환, ViewPager 페이지 전환 | 구 View 참조 없음; 복원 상태 정확; 숨겨진 인접 페이지는 비용 큰 탐색 미수행 |
| 동일 작품의 두 페이지; 다른 작품 완료 | 두 페이지 모두 같은 결과로 수렴; 무관한 대상은 버튼 변화 없음 |
| 다중 페이지 일부만 다운로드; GIF 아직 인코딩 중 | Partial / Finalizing, Available 불가 |
| 큐 항목 제거, 등록 거부, SAF 권한 취소 | 어느 경우에도 이를 근거로 다운로드 성공 선언 불가 |
| EOF 후 `finishWrite` 실패 | 명확히 실패 처리 및 정산, 사용 가능한 결과물 기록 생성 불가 |
| 파일 커밋 후 DB 실패; 각 커밋 창에서 프로세스 종료 | 결과물 보존, journal/재구축 멱등 복구, 오인 abort 금지 |
| 다시 다운로드 실패, 구 결과물 잔존 | Available과 Failed 공존 |
| 연타, 구 작업 지연 콜백, 겹치는 페이지 요청 | 중복 제거 정확; 구 콜백이 새 시도를 덮어쓰지 않음; 동시성으로 파일 훼손 없음 |
| 외부 삭제, SAF 권한 상실, 구 기록 미백필 | 재검증 수행; 오류를 미존재로 위장하지 않음; 백필 호환 유지 |
| 고빈도 진행률, 느린 구독자, 방대한 다운로드 이력 | 메모리 유한, 쓰기가 페이지를 기다리지 않음, 최종 스냅샷 정확 |
| 실제 다시 다운로드 클릭 | Skip에 삼켜지지 않고 요구된 재다운로드 전략 실행 |

순수 상태/동시성 테스트는 `kotlinx-coroutines-test` 가상 시간을 사용하며, 공유 `stateIn` 테스트에는 반드시 활성
collector가 있어야 합니다. Room 어댑팅과 journal은 실제 데이터베이스 통합 테스트가 필요하며, 생명주기와 파일 backend는
대응하는 Android 테스트를 사용합니다. 컴파일 점검은 새 모듈, app 및 일괄/우고이라 인터페이스와 관련된 기존 테스트를 포함합니다.

초기 완료 판단 기준은 사용자가 어느 진입점에서 다운로드하든 관련 페이지 어디에서나 올바른 버튼을 보고, 페이지가 알림을 놓치거나
재생성되더라도 복구되며, 명확한 실패가 성공으로 둔갑하지 않는 것입니다. 코드 품질은 이러한 검증 가능한 계약으로 보장합니다.
