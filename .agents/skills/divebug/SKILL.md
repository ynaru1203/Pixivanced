---
name: divebug
description: "[Pixivanced] 버그(이슈 링크, 이슈 번호 또는 크래시 스택)를 받았을 때의 전체 해결 사이클: 이슈 전체 조회, 코드 경로 추적, 근본 원인 확정, 최소 모범 사례 수정, 빌드 검증, 프로젝트 규칙에 따른 commit/push, 마무리 보고. 사용자가 버그를 전달하며 Codex가 문제를 이해하고 근본 원인을 찾아 수정해 달라고 할 때 사용합니다."
---

# $divebug — 버그 완전 분석 및 수정

흐름: **전체 조회 → 이해 → 원인 확정 → 최소 수정 → 검증 → 반영 → 보고**.

모든 단계는 슬쩍 건너뛸 수 있지만, 이 skill의 존재 이유 전부는 **단계를 건너뛰지 않는 것**입니다.

제약 사항(프로젝트 선호 사항이므로 위반하지 마세요):

- **`classic`에 직접 push**하며 PR이나 feature branch를 열지 않습니다(`$genupdate`와 동일).
- 커밋 메시지는 `fix(scope): 변경 내용을 한 줄로 설명 (#N)` 형식으로 작성하며, scope는 git log에 있는 기존 값(`image` / `download` / `net` / `novel` / `user` / `chat` / `search` / `lint` / `res` …)을 그대로 따릅니다.
- **변경 범위는 반드시 버그 범위와 일치**해야 하며, 겸사겸사 리팩토링을 끼워 넣지 않습니다.

## Codex 환경 안내

- **인자**: 사용자 메시지에서 `$divebug` 뒤에 오는 내용이 입력입니다 — 이슈 URL, `953` / `#953` 같은 숫자 번호, 또는 직접 붙여넣은 크래시 스택.
- **진행 상황 표시**: 시작할 때 `update_plan`으로 Phase 1–7을 계획으로 나열하고, 각 phase를 완료할 때마다 업데이트하며 건너뛰지 않습니다. Phase 1에서 이슈를 다 읽은 뒤 「🐛 증상 요약 + 이슈 링크」를 `update_plan`의 explanation에 적습니다(Phase 1 참고).
- **샌드박스**: `gh`, `curl` 스크린샷 다운로드, `git push`에는 네트워크가 필요하고, `git commit`에는 `.git` 쓰기가 필요하며, `./gradlew`에는 `~/.gradle` 쓰기 및 의존성 다운로드가 필요할 수 있습니다. 샌드박스에 막히면 **승인 절차에 따라 권한 승격을 요청한 뒤 동일한 명령을 다시 실행**하세요. 샌드박스를 우회하는 다른 명령으로 바꾸거나, 막혔다고 해서 검증이나 반영을 건너뛰지 마세요.
- **파일 수정**은 `apply_patch`, 코드 검색은 `rg`를 사용합니다.

## Phase 1 — 이슈 전체 조회

제목만 믿지 말고, 마지막 댓글만 믿지도 마세요.

```bash
gh issue view <N> --repo ynaru1203/Pixivanced --json title,body,state,createdAt,labels,comments
```

- **제목이 아니라 body를 읽으세요.** 재현 단계, 기대 동작 vs 실제 동작, 스크린샷, 크래시 스택이 모두 body에 있습니다.
- **댓글도 읽되 노이즈를 구분하세요.** 지나가던 사용자의 댓글은 종종 *다른* 문제를 설명합니다. **원래 보고자의 body만이 유일한 사실 출처**입니다.
- **스크린샷은 반드시 확인하세요**: body 안의 `https://github.com/user-attachments/...` 이미지를 한 장씩 `curl -sL <url> -o /tmp/divebug-<N>-1.png`로 내려받은 뒤 `view_image`로 열어 보세요. 시각적 증거가 텍스트 설명을 정면으로 뒤집는 경우가 많습니다.
- **크래시 스택에서 어떤 빌드 변형인지 확인하세요**: `applicationId`가 `com.pixivanced.app.debug`(또는 기본 suffix `.cshaft`)면 debug 빌드, `com.pixivanced.app`(또는 `.pshaft`)면 release 빌드이며, `IS_LITE`가 true면 google(Play) 채널입니다.
- **보고자의 앱 버전을 기록하세요.** 이미 오래전에 수정된 버전에 대해 버그를 보고하는 경우가 흔하므로 먼저 `git log --oneline <tag>..HEAD -- <관련 디렉터리>`로 이미 수정되었는지 확인하세요.
- 이슈가 사실은 외부 PR일 수도 있습니다(이 저장소에는 활발한 외부 기여자가 있습니다). PR이면 `gh pr view <N>`으로 diff를 먼저 확인한 뒤 보완할지 직접 다시 작성할지 결정하세요.

body가 너무 부실해서 손을 댈 수 없다면(「안 돼요」 한 마디뿐인 경우) → **멈추고 명확히 물어보세요**. 추측으로 수정하지 마세요.

**한 줄 요약을 눈앞에 고정하세요.** 이슈를 다 읽은 뒤, (근본 원인이 아닌) 「증상」을 30자 안팎의 쉬운 말로 한 줄 작성해 `update_plan`의 explanation에 넣고, 두 번째 줄에는 전체 이슈 링크를 적으세요. 동시에 사용자에게도 진행 상황 업데이트로 보냅니다:

```text
🐛 구버전에서 다운로드한 이미지를 신버전에서 다운로드 완료로 인식하지 못함
🔗 https://github.com/ynaru1203/Pixivanced/issues/953
```

이후 매번 `update_plan`을 호출할 때마다 이 두 줄을 함께 유지하여 전체 실행 동안 「지금 무엇을 고치고 있는지」가 항상 보이게 합니다. Codex에는 Claude Code의 `statusLine` 프로토콜이 없으므로 `.claude/skills/divebug/statusline.sh`를 호출하지 말고, 그것이 사용하는 `/tmp/divebug-summary-<N>.txt`도 작성할 필요가 없습니다.

## Phase 2 — 코드 경로 추적

**증상을 일으키는 바로 그 `file:line`**을 찾아내세요. 아키텍처에서 추론하지 말고 실제 코드에서 추적하세요.

- 스크린샷에 보이는 사용자 노출 문구(`画师ID:`, 에러 문구, 로그 라인)나 body에 언급된 `strings.xml` key / resource id를 grep하세요.
- 「기능 진입점 → 렌더링 → 동작」까지 끝까지 따라가세요. 진입점에서 멈추지 마세요.
- **⚠️ 이 프로젝트는 V2 / V3 두 세트의 UI가 공존하므로 사용자가 어느 쪽에 있는지 먼저 파악하세요.** 이 저장소에서 가장 잦은 오수정 원인입니다:
  - 구버전은 `ceui/lisa/`(`UActivity`, `FragmentSingleIllust`…), 신버전은 `ceui/pixiv/`(`UserActivityV3`, `ArtworkV3Fragment`, `ui/search/v3/`…)에 있습니다.
  - 라우팅 스위치는 `Shaft.sSettings.isUseArtworkV3`입니다(예: `app/src/main/java/ceui/lisa/activities/UActivity.kt:134`에서 조건에 맞으면 즉시 `UserActivityV3`로 전환하고 `finish()`합니다).
  - 사용자 스크린샷의 모습이나 「신규 UI/구 UI」 언급 여부에 따라 어느 트리를 수정할지 결정합니다. **양쪽 트리에 모두 같은 버그가 있는 경우가 흔합니다 — Phase 3을 참고하세요.**
- 문구 수정이 포함될 때는 `values-en / -ja / -ko / -ru / -tr / -zh-rTW` 로케일 세트를 확인하세요. `scripts/find_missing_used_strings.py`로 누락을 찾을 수 있습니다.

## Phase 3 — 근본 원인 확정

**손을 대기 전에, 먼저 한 문장으로 근본 원인을 말로 정리하세요**: *「`file.kt:LINE`에서 Y를 사용해 X를 처리하지만, Z 상황에서 Y가 잘못된다.」*

이 문장을 말할 수 없다면 아직 찾지 못한 것이므로 Phase 2를 계속하세요.

- **해당 줄들의 git 히스토리를 읽으세요**: `git log -L /pattern/,+5:<file>` 또는 `git log --oneline -- <file>`. 이전의 「수정」이 이번 버그를 유입시킨 경우가 흔합니다. 그때 무엇을 고치려 했는지 알아야 *이전* 버그를 다시 되살리지 않습니다.
- **같은 패턴의 자매 파일을 찾으세요.** copy-paste된 UI 코드에서는 파일 간 전파가 기본입니다:
  - V2에 있으면 → V3에서 같은 이름의 대응 파일을 찾으세요(반대도 마찬가지).
  - 하나의 holder / fragment / adapter에 있으면 → 모든 형제 파일을 grep해서 함께 확인하세요.
  - **한 번의 commit으로 모든 인스턴스를 수정하세요.** 절반만 고치면 사용자가 두 번째로 같은 버그를 다시 보고하게 됩니다.
- 저장소 안내 문서(`AGENTS.md`, `CLAUDE.md`)에 이번 수정 방식과 관련된 프로젝트 관례가 있는지 확인하세요. 파일이 없으면 건너뜁니다.

## Phase 4 — 최소 수정

수정의 크기는 버그의 크기와 같아야 합니다.

- **겸사겸사 리팩토링을 끼워 넣지 마세요.** 하나의 commit은 한 가지 일만 다룹니다.
- **패치를 덧대기보다 망가진 코드를 삭제하는 것을 우선하세요.** 특정 Span / fallback / 분기가 버그의 원인이고 명확한 가치가 없다면 → 삭제하세요. 시각적 결과는 동일하고 + 코드는 더 적어지며 + 미래의 회귀 지점도 하나 줄어듭니다.
- **코드를 삭제할 때는 그로 인해 불필요해진 import / 변수도 함께 지우세요.** 반쪽짜리 정리를 남기지 마세요.
- **한 줄짜리 버그를 고치려고 새 feature flag / 추상화 계층 / helper를 만들지 마세요.**
- **「발생해서는 안 되는」 경로에 try-catch 방어 코드를 추가하지 마세요** — 그건 다음 버그를 숨기는 행위입니다. 이 저장소는 이미 「예외를 삼키는 방어 코드」로 한 번 크게 덴 적이 있습니다(`fix(net): review 回补——守卫挂最外层、放行 CancellationException` 참고). 방어해야 한다면 올바른 계층에서 처리하고, **항상 `CancellationException`은 통과시키세요**.
- 플랫폼 API를 호출할 때는 `minSdk 24 / compileSdk 36`을 주의하세요: **lint의 `NewApi`는 fatal**이며, 버전이 높은 API 호출은 컴파일 타임에는 아무 표시가 나지 않다가 구형 기기에서만 `NoSuchMethodError`로 터집니다.

## Phase 5 — 검증

Agent shell에서 `gradlew`가 Java를 찾지 못하면 먼저 JDK를 지정하세요:

```bash
export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
```

변경 성격에 따라 선택하세요(github 채널 = 사용자가 실제로 설치하는 빌드):

| 수정한 내용 | 실행할 명령 |
|---|---|
| 모든 Kotlin/Java 코드 | `./gradlew :app:compileGithubDebugKotlin` |
| 플랫폼 API / 새 framework 호출을 건드린 경우 | `./gradlew :app:lintGithubDebug` 추가 실행(`NewApi` fatal, 기존 항목은 `lint-baseline.xml`에 있음) |
| 순수 로직(다운로드/네트워크/feed/websocket 등 테스트가 있는 영역) | `./gradlew :app:testGithubDebugUnitTest`, 그리고 **해당 버그를 재현하는 테스트 추가** 고려 |
| 순수 UI / 레이아웃 | 컴파일 통과 ≠ 화면이 제대로 보임 — **사용자에게 실기기 렌더링 검증을 하지 못했음을 명확히 알리세요** |

실행하지 않은 작업은 「미실행(사유)」로 적어야 하며, **통과했다고 적으면 안 됩니다**.

커밋 전에 자신의 변경 사항을 `git diff`로 확인하여, 실수로 건드린 무관한 파일, 지우지 않은 디버그 로그, 정리하지 않은 import가 있는지 집중 점검하세요.

## Phase 6 — 반영

```bash
git status --short               # 먼저 무관한 dirty 파일이 있는지 확인
git add <file1> <file2>          # 명시적 경로로 stage, 절대 git add -A / git commit -a 사용 금지
git status --short               # 한 번 더 훑어보고 자신이 수정한 파일만 stage되었는지 확인
git commit -m "fix(scope): 한 줄 요약 (#N)"
git push origin classic
```

- **`git add -A`는 사용자가 작업 중이던 내용을 조용히 버그 수정 커밋에 함께 묶어 버립니다.** 매번 명시적 경로를 사용하세요.
- **commit 제목에 이슈 번호 `(#N)`을 포함해야** GitHub에서 자동으로 연결됩니다.
- commit trailer는 현재 세션 / 저장소에 명시된 서명 규칙을 따르며, 규칙이 없으면 추가하지 마세요. Claude 전용 `Co-Authored-By: Claude …` / `Claude-Session` trailer를 그대로 복사하거나 근거 없이 Codex 서명을 지어내지 마세요.
- push가 거절되면(원격에 새 커밋이 있음) → `git pull --rebase origin classic` 후 다시 push하며, **force push는 금지**합니다. rebase 충돌이 다른 사람의 파일에서 발생하면 멈추고 질문하세요.
- **이미 push한 commit을 amend하지 마세요.** 잘못 고쳤으면 새 커밋을 다시 push하세요.
- **`--no-verify`로 hook을 우회하지 마세요.** hook이 실패하면 hook 문제를 고치세요.
- 수정 후 사용자에게 설치해서 검증받으려면 → 사용자가 로컬에서 빌드하도록 안내하세요. **`assembleGithubRelease`를 대신 실행하지 마세요**(시간이 오래 걸리고 + 서명 키가 사용자에게 있음, `$genupdate`와 동일한 규칙).

## Phase 7 — 마무리 보고

한 번의 실행이 끝나면 한눈에 읽히는 고정 순서의 결과 요약을 제공하세요:

1. **한 줄 근본 원인**(`file:line` + 왜 잘못되었는지)
2. **수정한 파일 목록**, 자매 파일도 함께 고쳤는지 또는 영향이 없음을 확인했는지
3. **검증 상태**: 어떤 gradle 작업이 통과했는지; UI 변경은 「실기기 렌더링 검증 미실시」를 명시
4. **반영 위치**: `push 완료 → classic @ <짧은 sha>`; push하지 않았다면 `미푸시(사유)`를 적고 비워두지 않음
5. **마지막 줄**에는 단독 줄로 클릭 가능한 전체 이슈 링크(클릭되지 않는 단순 `#N`으로 쓰지 마세요):

```text
🔗 https://github.com/ynaru1203/Pixivanced/issues/953
```

## 안티패턴(모두 겪어본 실수들)

- 「제목에 X가 망가졌다고 하니 X를 고치자」 — body를 읽지 않으면 X는 보고자가 설명한 진짜 문제 Y의 하위 증상일 뿐일 수 있습니다.
- 「최신 댓글에 Z라고 적혀 있네」 — 보고자가 아닌 사람의 댓글은 대부분 다른 이야기입니다. body를 기준으로 삼으세요.
- 「이 버그는 이 파일 하나에만 있을 거야」 — copy-paste된 UI에는 거의 반드시 쌍둥이 형제가 있으므로 **반드시 grep**하세요. V2/V3 두 트리는 특히 그렇습니다.
- V3만 고치고 V2를 잊거나(또는 그 반대로 해서) 사용자가 `isUseArtworkV3`를 끄면 바로 재현되는 경우.
- 「원래 설계 의도를 보존」하려고 어색한 우회 수정을 선택하는 경우 — 때로는 원래 설계 자체가 버그이며 삭제하는 것이 올바른 수정입니다.
- 버그 수정과 로컬에서 진행 중이던 작업을 함께 commit하는 것. `git diff --stat`을 먼저 확인하고 자신의 파일만 stage하세요.
- catch를 추가해 예외를 삼켜버리고 수정했다고 치는 것.
- 샌드박스가 `gradlew` / `git commit` / `git push`를 막았다고 건너뛴 뒤 「수정 완료」라고 보고하는 것. 막히면 권한 승격을 요청해 재실행하고, 실행할 수 없으면 미완료로 사실대로 보고하세요.

## 막혔을 때

억지로 추측하지 말고 **멈춰서 물어봐야 할** 두 가지 상황:

1. **body에 설명된 경로가 재현되지 않을 때** — 사용자에게 어떤 UI 진입점을 탔는지, V2인지 V3인지, 어떤 채널/버전 번호인지 물어보세요.
2. **잘못된 줄을 찾았지만 올바른 값이 무엇이어야 할지 판단할 수 없을 때** — 추측을 push하지 마세요. 물어보거나, 사용자가 진단용 변경 사항의 직접 push를 승인한 경우 **로그만 추가하는 진단 commit**을 push하여 다음 버그 리포트에서 더 많은 데이터를 확보하세요.
