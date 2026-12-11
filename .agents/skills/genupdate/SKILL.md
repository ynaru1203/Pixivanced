---
name: genupdate
description: "Pixivanced 릴리스: 버전 확인, 간결한 변경 로그 정리, classic 브랜치에 커밋, 태그 생성 및 GitHub Actions 자동 APK 배포 추적. 사용자가 $genupdate, /genupdate를 호출하거나 Pixivanced 새 버전 릴리스/배포를 요청할 때 사용합니다. 단순 버전 번호 변경, commit/push, 실기기 설치 또는 이 skill 편집만으로는 릴리스 요청에 해당하지 않습니다."
---

# genupdate — Pixivanced 릴리스

프로젝트의 Claude skill 릴리스 규칙을 따르며, Codex의 터미널 도구와 `git`, `gh`를 사용해 작업을 수행합니다. 실행 전에 현재 `.github/workflows/gradle.yml`을 읽어 실제 CI 구성을 기준으로 삼으며, Claude 전용 도구나 설정에는 의존하지 않습니다.

## 릴리스 규칙

- 저장소는 `ynaru1203/Pixivanced`이며 PR이나 feature branch를 열지 않고 `classic`에 직접 push합니다.
- 버전은 `app/build.gradle`에 정의되어 있습니다. 최근 `versionCode`는 버전마다 **100**씩 증가하므로 이전 시맨틱 버전 계산식을 쓰지 말고 먼저 히스토리를 대조하세요.
- 경량 태그 `vX.Y.Z`를 사용하여 배포할 모든 변경 사항이 포함된 최종 버전 커밋을 가리키며, 커밋 메시지는 보통 `chore(release): X.Y.Z`입니다.
- APK 파일명은 `Pixivanced_X.Y.Z_classic.apk`입니다.
- 태그를 push하면 CI가 빌드, 서명, 공개 release 생성 및 APK 업로드를 트리거합니다. 정상 흐름에서는 수동으로 release를 생성하거나 이전 로컬 APK를 업로드하지 않습니다.
- 변경 로그는 간결하게 「신규 기능 / 주요 수정 / 기타」로 나누며, 각 항목은 한 문장의 짧은 구문으로 작성합니다.

## 1. 저장소, 버전 및 릴리스 범위 확인

현재 디렉터리, 인접한 `Pixivanced` 디렉터리 또는 이 skill의 심볼릭 링크를 해석한 실제 경로에서 저장소를 찾습니다. remote가 위 저장소와 일치하는지 확인한 뒤 저장소 루트 디렉터리에서 명령을 실행하며, 다른 프로젝트에서 릴리스하지 마세요.

```bash
git status --short --branch
git diff --stat
git diff --cached --stat
git ls-files --others --exclude-standard
git log --oneline -5
git remote -v
gh auth status
gh release list --repo ynaru1203/Pixivanced --limit 10 --json tagName,isDraft,isPrerelease,isLatest,publishedAt
```

버전 정의, 최근 버전 커밋, 현재 workflow 및 직전 정식 classic release의 본문과 첨부 파일을 읽습니다. 초안(draft), 프리릴리스 및 다른 브랜치의 release는 제외하고, 목록의 첫 번째 항목을 바로 이전 버전으로 간주하지 마세요. 직전 정식 버전 태그부터 이번 후보 커밋까지의 범위로 변경 로그를 생성합니다.

버전 선택 우선순위: 사용자가 명시적으로 지정한 버전 → 현재 이미 수정되어 있으나 아직 릴리스되지 않은 버전 → 이미 릴리스된 버전에서 patch 증가. 새 버전이 필요할 때는 최근 규칙에 맞춰 `versionCode`를 함께 증가시킵니다. 이미 완료된 버전 업그레이드는 그대로 사용하고 중복 증가시키지 않으며, 사용자 의도나 버전 히스토리에 충돌이 있을 때만 질문합니다.

기본적으로 이번 릴리스 범위에 해당하는 변경 사항만 커밋합니다. 사용자가 모든 local changes를 포함하라고 명시적으로 요청한 경우 관련된 tracked 및 untracked 파일을 점검해 포함하되, 자격 증명, 임시 파일 또는 빌드 산출물은 커밋하지 마세요. 다른 세션의 수정 사항이나 staged 내용을 덮어쓰지 마세요. 답변이 필요 없는 점검과 준비를 먼저 완료한 뒤, 컨텍스트에서 확정할 수 없는 범위만 질문합니다.

최신 원격 상태를 가져와 `classic`과 원격의 관계를 확인하고, 브랜치를 강제 push하거나 알 수 없는 변경 사항을 버리지 마세요. 로컬 태그만 보지 말고 `git ls-remote --tags origin`으로 태그를 대조하세요. 단순히 변경 로그 작성, 버전 업그레이드 또는 이 skill 수정만 요청받은 경우 해당 범위까지만 수행하고 릴리스를 트리거하지 마세요.

## 2. 변경 로그 준비 및 릴리스 점검

이번 후보 커밋을 확정하고, 커밋 히스토리와 실제 diff를 결합해 사용자가 포함을 승인했으나 아직 커밋되지 않은 변경 사항까지 포함해 배포 대상을 점검합니다.

- **신규 기능**: 사용자가 체감할 수 있는 새로운 기능과 진입점.
- **주요 수정**: 크래시, 메모리, 데이터, 호환성 등 사용에 영향을 미치는 문제.
- **기타**: UI, 문구, 인터랙션의 가벼운 조정.
- 같은 주제의 여러 커밋은 하나로 합치고, 항목이 없는 분류는 억지로 채우지 말고 생략합니다.
- commit hash, 이슈 번호 또는 파일명을 넣지 않으며, 이모지, 형용사 또는 빈말을 늘어놓지 않습니다.
- 순수 `refactor`, `docs`, `chore`는 로그에 적지 않으며, 커밋 접두사만 보지 말고 실제 영향을 기준으로 판단합니다.
- 전체 길이는 한 화면에 읽힐 정도로 유지하고, git log를 그대로 release에 붙여넣지 마세요.

전체 Markdown을 실제 줄바꿈을 유지한 채 임시 notes 파일에 기록하고, 정확한 버전, 릴리스 범위 및 로그 초안을 보여줍니다.

**기본적으로 먼저 사용자에게 변경 로그를 검토받은 뒤 릴리스 태그를 push합니다.** 현재 CI는 태그가 push되면 즉시 공개 release를 생성하므로 검토를 태그 이후로 미룰 수 없습니다. 사용자가 현재 초안을 이미 승인했거나, 추가 확인 없이 바로 릴리스하라고 명시적으로 요청한 경우 그 승인을 따르고 중복 질문하지 않습니다. 검토 대기가 필요하다면 이미 승인된 점검과 수정을 먼저 완료하고, 이것이 본 skill의 기본 요구사항임을 안내하며 이 `SKILL.md`를 링크하세요.

실제 변경 사항에 따라 필요한 검증을 실행하고, 여전히 유효한 기존 검증 결과는 재사용합니다. 현재 CI에는 단위 테스트, Room schema 검사, 전체 모듈 lint, release 빌드 및 후속 instrumentation 테스트가 포함되어 있으므로 현재 workflow를 기준으로 삼으세요. release 전용 lint나 빌드 문제가 발생하면 baseline을 수정해 에러를 숨기지 말고 근본 원인을 해결하세요.

## 3. 버전 커밋 및 태그 push

먼저 승인된 기능 변경 사항을 커밋한 뒤 최종 버전 커밋을 완료합니다:

- 버전 업그레이드가 아직 커밋되지 않은 경우: `chore(release): X.Y.Z`를 사용해 버전 파일을 커밋합니다.
- 현재 HEAD가 이미 완전한 버전 커밋인 경우: 그대로 재사용합니다.
- 버전은 일찍 올렸으나 그 이후에 이번 릴리스에 포함할 기능 커밋이 추가된 경우: 해당 변경 사항들 뒤에 최종 release 커밋을 추가하고, 버전 파일을 더 수정할 필요가 없다면 `--allow-empty`로 릴리스 지점을 표시할 수 있습니다. 이전 버전 커밋에 태그를 붙여 후속 기능을 누락해서는 안 됩니다.

현재 저장소의 커밋 규칙을 따르며 Claude 설정에서 작성자나 서명을 그대로 복사하지 마세요. 최종 커밋을 `VERSION_SHA`로 기록하고 `classic`에 push한 뒤 원격 브랜치 SHA를 대조 확인합니다.

현재 workflow는 태그 실행 중 `origin/classic` 또는 `origin/master`를 다시 checkout하므로 태그 SHA만으로는 APK가 해당 커밋에서 빌드되었음을 보장하지 못합니다. workflow를 읽어 이 동작이 여전히 존재하는지 확인하고, 존재한다면 태그 push 전에 대상 브랜치가 여전히 `VERSION_SHA`와 같은지 확인하며 릴리스 도중 무관한 커밋을 더 push하지 말고, 이후 CI 로그에서 실제로 checkout된 SHA를 검증하세요.

태그가 아직 존재하지 않음을 확인한 뒤:

```bash
git tag "$TAG" "$VERSION_SHA"
git push origin "refs/tags/$TAG"
```

여기서 `TAG`는 `vX.Y.Z`입니다. 동일한 태그가 이미 이번 커밋을 가리키고 있다면 중복 생성을 피하고 기존 CI와 release를 이어서 확인합니다. 태그 충돌이 있으면 먼저 원격 태그, 기존 release(초안 포함) 및 실행 상태를 확인하고 아래 실패 복구 규칙에 따라 처리합니다.

## 4. 해당 CI 실행 추적

```bash
gh run list --repo ynaru1203/Pixivanced --workflow gradle.yml --event push --commit "$VERSION_SHA" --limit 10 --json databaseId,headSha,headBranch,event,status,conclusion,url
gh run view "$RUN_ID" --repo ynaru1203/Pixivanced --json status,conclusion,headSha,jobs,url
```

태그, 커밋 SHA 및 이벤트를 기준으로 이번 실행을 매칭하며, 같은 SHA의 브랜치 빌드나 다른 최신 실행을 태그 빌드로 착각하지 마세요. 태그를 방금 push해 실행이 아직 조회되지 않으면 잠시 기다린 뒤 다시 조회합니다. 장시간 대기는 백그라운드 프로세스나 60초 이하의 분할 조회를 사용하고, 사용자에게 의미 있는 진행 상황을 보고하세요.

명령 종료 코드나 release 존재 여부만 보지 말고 모든 필수 job과 실행의 최종 `conclusion`을 명확히 확인하세요. 현재 instrumentation job은 release 업로드 이후에 실행되므로 첨부 파일이 올라왔다고 해서 모든 검사가 통과한 것은 아닙니다. 동시에 CI가 실제로 빌드한 커밋도 검증하며, 후보 SHA와 일치하지 않으면 이번 후보 버전 릴리스 검증이 성공했다고 선언해서는 안 됩니다.

### 실패 복구

- runner, 네트워크 등의 일시적 실패는 동일 후보 버전의 실패한 작업만 제한적으로 재실행할 수 있습니다.
- 코드, 테스트 또는 lint 문제로 확인되면 먼저 수정하고 관련 검증을 마친 뒤 커밋하세요.
- 해당 태그에 release(초안 포함)나 배포된 첨부 파일이 전혀 없고, 이전 실행이 이미 종료 또는 취소되었으며, 수정 후 재배포가 기존 승인 범위에 속할 때만 실패한 태그를 바로잡을 수 있습니다. 먼저 원격의 이전 SHA를 기록하고, 동시 변경을 덮어쓰지 않도록 명확한 예상 SHA를 지정한 lease 업데이트를 사용하세요. 지속적인 실패를 가리기 위해 태그를 반복 이동하지 마세요.
- release나 첨부 파일이 이미 생성된 경우 임의로 태그를 이동하거나 release를 삭제 후 재생성하거나 APK를 교체하지 마세요. 먼저 구체적인 수정 및 재릴리스 방안을 준비하고, 명확한 사전 승인이 있으면 따르되 없으면 실제 영향을 설명한 뒤 필요한 확인을 요청하세요.

## 5. 로그 작성 및 릴리스 결과 검증

CI가 생성한 release를 조회합니다:

```bash
gh release view "$TAG" --repo ynaru1203/Pixivanced --json url,body,assets,isDraft,isPrerelease,tagName
```

확인된 변경 로그와 **이번 CI가 생성한 SHA1 / SHA256 체크섬 블록**을 합쳐 `NOTES_FILE`에 기록합니다. 체크섬 내용은 빠짐없이 유지하며 다른 버전이나 이전 로컬 APK의 체크섬 값으로 대체하지 마세요. 여러 줄 본문 전달에는 파일을 사용합니다:

```bash
gh release edit "$TAG" --repo ynaru1203/Pixivanced --latest --notes-file "$NOTES_FILE"
```

마지막으로 확인 사항: 원격 태그가 최종 릴리스 커밋을 가리키는지, CI 실제 빌드 SHA가 이와 일치하는지, 모든 필수 검사가 성공했는지, 버전이 올바른지, release가 정식 공개 버전이며 latest로 표시되었는지, 올바른 이름의 APK와 다운로드 링크 및 체크섬이 존재하는지 점검합니다. CI가 첨부 파일을 생성하지 못한 경우 해당 단계를 진단하며, 수동으로 빈 release를 만들어 실패를 가리지 마세요.

최종적으로 release 페이지, APK 다운로드, tag 세 개의 링크를 제공하고, 남아 있는 CI 문제나 미커밋 변경 사항이 있다면 사실대로 설명합니다. 위 검증을 모두 마친 경우에만 릴리스 성공을 보고할 수 있습니다.
