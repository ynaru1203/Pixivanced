---
name: genupdate
description: "Pixivanced 릴리스를 진행합니다 — 버전 올리기, 태그 지정, 간결한 변경 로그 초안 작성, latest로 표시된 GitHub 릴리스 생성, 프로젝트 명명 규칙에 따른 APK 업로드. 사용자가 /genupdate를 입력하거나 '릴리스 / 새 버전 배포 / cut a release'를 요청할 때 사용합니다."
---

# /genupdate — Pixivanced 릴리스 파이프라인

「버전 번호 변경 → commit/push → tag → CI 자동 build/release 생성 → changelog 보완」을 한 번에 처리합니다. 매 단계마다 기억에 의존해 추측하지 말고 직전에 어떻게 했는지 먼저 확인하세요.

제약 사항(프로젝트 선호 사항이므로 위반하지 마세요):
- **`classic`에 직접 push**하며 PR이나 feature branch를 열지 않습니다.
- **Tag는 반드시 버전 번호 커밋(`chore(release): X.Y.Z`)을 가리켜야** 하며, 그보다 이전의 기능 커밋을 가리키면 안 됩니다.
- **변경 로그는 간결하게** — 세 단락 `신규 기능 / 주요 수정 / 기타`로 구성하며, 각 항목은 한 문장으로 작성하고 합칠 수 있으면 합칩니다.
- **APK 파일명 `Pixivanced_{version}_classic.apk`** — 대소문자와 밑줄 위치를 이전 release와 엄격히 동일하게 맞춥니다.

## 절차

### 0. 시작 전 상태 확인

```bash
git status                                          # clean 상태이거나 app/build.gradle만 수정되어 있어야 함
git log --oneline -1                                # classic 최신 커밋인지 확인
gh release list --repo ynaru1203/Pixivanced -L 3    # 직전 버전 번호 = $PREV 확인
```

`app/build.gradle`의 버전 번호가 아직 수정되지 않았다면 사용자에게 새 버전 번호를 물어보고, 사용자가 이미 직접 수정했다면 diff에서 읽어옵니다.

### 1. Commit + push 버전 번호

```bash
git add app/build.gradle
git commit -m "chore(release): X.Y.Z"   # 끝에 Co-Authored-By 포함, 전역 규칙 참고
git push origin classic
```

이 커밋의 sha = `$VERSION_SHA`를 기록해 둡니다.

### 2. Tag + push tag

```bash
git tag vX.Y.Z $VERSION_SHA            # lightweight tag, -a 사용 금지
git push origin vX.Y.Z
```

**태그가 이미 존재하지만 잘못된 커밋을 가리키고 있는 경우**(예: 사용자가 실수로 특정 feature 커밋에 미리 태그를 건 경우):

```bash
git tag -d vX.Y.Z
git push origin :refs/tags/vX.Y.Z
git tag vX.Y.Z $VERSION_SHA
git push origin vX.Y.Z
```

이 단계는 force-tag이므로 태그를 옮기기 전에 사용자에게 한 마디 확인을 받으세요.

### 3. 간결한 변경 로그 생성

`git log $PREV..HEAD --oneline`을 읽고 아래 규칙에 따라 세 단락으로 분류합니다:

- **신규 기능** — `feat(*)` 커밋; 기능적으로 사용자가 체감할 수 있는 항목(picker, 새 필터 기준, 새 페이지 진입점, 딥링크 등)
- **주요 수정** — `fix(*)` 중 크래시 / OOM / 데이터 어긋남 / 호환성 오류 / GitHub issue와 연결된 항목; 여러 자잘한 수정은 「다수의 크래시 및 메모리 문제」 한 줄로 통합
- **기타** — UI 미세 조정, 문구 최적화, 길게 누르기 제스처, 순수 polish

간결성 원칙(**이 원칙이 skill의 핵심이며, 위반 시 반려됩니다**):
- 한 항목 = 짧은 한 문장, commit hash, issue #, 파일명 포함 금지
- 같은 주제의 여러 커밋은 한 줄로 통합(예: 3개의 bulk-select 수정 → 「일괄 선택 테두리 모서리 둥글기 정렬」)
- `refactor` / `docs` / `chore`는 모두 제외
- 이모지 남발 금지, 형용사 남발 금지, "전면 최적화", "대폭 개선" 같은 빈말 금지
- 분량 참고: 단락당 3-6개 항목, 전체 길이는 한 화면에 들어올 정도

예시(v4.7.1 실전 사례):

```
v4.7.1 변경 로그

신규 기능
- pixiv 공식 알림 및 공지사항 센터 연동
- V3 검색 필터: 일러스트/만화에 「종횡비」「해상도」 추가, 소설에 「본문 길이」 및 「예상 읽기 시간」 추가
- V3 검색: 멤버십 회원은 남성향/여성향 인기순 정렬 가능
- 투고 기간 picker를 공식 앱에 맞춰 7행 플랫 레이아웃으로 변경
- shaftintent://search 외부 딥링크 검색 호출 지원
- 작가가 만화 작품을 보유한 경우 프로필에 만화 탭 추가

주요 수정
- 열람 기록으로 인한 CursorWindow OOM 수정
- 다운로드 관리자 동시성 크래시 수정
- 슬라이드쇼 Handler 누수 수정
- R18 랭킹이 전역 필터에 의해 비워지는 문제 수정
- 업데이트 설치 API 오류 수정 및 브라우저 폴백 추가
- 다수의 크래시 및 메모리 문제 수정
- 검색 고정 태그가 기록에 밀려나지 않도록 수정
- 상세 페이지 관련 작품/댓글 빈 상태, 흰색 여백, 하단 안전 영역 수정
- 일괄 선택 테두리 모서리 둥글기 정렬
- 역방향 이미지 검색 에러 문구 최적화

기타
- 상세 페이지 제목/작가 길게 눌러 복사
- ID 검색 시 숫자가 아닌 문자 자동 제거
- 인기 태그 길게 눌러 대표 일러스트 바로 보기
```

**초안은 먼저 사용자에게 확인받은 뒤**, 수정이 끝나면 업로드합니다.

### 4. CI의 release 생성 대기(v4.8.3부터 완전 자동)

**tag push가 곧 릴리스 트리거입니다** — `.github/workflows/gradle.yml`은 `v*.*.*` tag에 대해 자동으로 다음을 수행합니다:
release APK 빌드 → `Pixivanced_{ver}_classic.apk`(classic 브랜치)로 명명 → SHA-1/SHA-256 계산 →
release 생성 및 APK 업로드. **수동으로 `gh release create`를 실행하거나 로컬에서 빌드/APK 업로드를 하지 마세요.**

```bash
gh run list --repo ynaru1203/Pixivanced -L 3          # tag가 트리거한 run 찾기
gh run watch <run_id> --repo ynaru1203/Pixivanced     # 완료까지 대기(약 10분, 백그라운드 실행 권장)
```

**watch의 종료 코드는 신뢰할 수 없으므로, 끝난 뒤 반드시 `gh run view <run_id>`로 각 단계의 ✓/X를 확인하세요.**
만약 `Build release apk`가 `lintVitalGithubRelease`에서 실패했다면, debug 빌드에서는 돌지 않는
release 전용 lint(NewApi fatal 단골)이므로 수정 → commit → 태그를 새 head로 이동
(`git push origin :refs/tags/vX.Y.Z && git tag -d ... && git tag ... HEAD && git push origin vX.Y.Z`)
하면 CI가 다시 실행됩니다. release가 아직 생성되지 않은 상태에서는 태그를 옮겨도 손실이 없으므로 사용자 확인을 기다리지 않아도 됩니다.

### 5. release notes 보완

CI가 생성한 release notes는 기본 폴백 문구 「Release vX.Y.Z」 + SHA 체크섬 블록입니다(tag가 lightweight라서
추출할 message가 없음). `gh release edit`을 사용해 사용자가 확인한 changelog를 입력하고,
**끝부분에 CI가 계산한 SHA 블록을 유지하세요**(기존 body에서 복사):

```bash
gh release view vX.Y.Z --repo ynaru1203/Pixivanced --json body -q .body   # SHA 블록 복사
gh release edit vX.Y.Z --repo ynaru1203/Pixivanced --latest --notes "<changelog + SHA 블록>"
```

마지막으로 release 페이지, APK 다운로드 링크, tag 링크 세 가지를 출력합니다.

## 자주 걸리는 함정

- **lintVital로 인한 릴리스 차단**: release 빌드에서만 `lintVitalGithubRelease`가 실행되며 NewApi는 fatal입니다 —
  평소 debug가 전부 통과하더라도 릴리스 빌드가 된다는 보장은 없습니다. baseline에 넣지 말고 pre-26 호환 구현으로 수정하세요.
- **versionCode**: 최근 규칙은 버전마다 **+100**(4.8.0→41000, 4.8.1→41100, 4.8.2→41300,
  4.8.3→41400)이며, 이전 공식 `major*10000+minor*100+patch*10`이 아닙니다. 맞지 않으면 멈추고 질문하세요.
- **GitHub release가 이미 존재하는 경우**: `gh release edit`으로 notes를 수정하고 delete-recreate는 하지 마세요(download_count가 초기화됩니다).
- **tag를 이미 push했지만 잘못된 커밋을 가리키는 경우**: release가 이미 생성되었을 때(다운로드 수가 있을 때)는 태그 이동 전 사용자에게 먼저 확인받고,
  release가 아직 생성되지 않았을 때(CI 실패)는 바로 이동합니다.
