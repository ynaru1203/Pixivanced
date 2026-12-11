#!/usr/bin/env bash
# Claude Code 상태 표시줄 스크립트 — /divebug용 (프로젝트 단위, 저장소와 함께 공유).
#
# 현재 세션의 마지막 /divebug 정보를 하단 표시줄 2줄에 고정합니다:
#   1. 초록색 한 줄 한국어/영문 버그 요약 (현재 수정 중인 내용)
#   2. issue 링크 — OSC 8 지원 터미널(iTerm2 / Kitty / WezTerm)에서는 클릭 가능,
#      기타 터미널(예: macOS Terminal)에서는 일반 텍스트 URL로 표시됩니다.
# 실행 기간 내내 두 줄이 화면에 유지됩니다.
#
# 프로젝트 .claude/settings.json의 statusLine에 연결됩니다: Claude Code가 stdin으로
# JSON(transcript_path / cwd 포함)을 전달하면 이 스크립트가 값을 읽어옵니다.
#
# issue 번호는 transcript 내 /divebug의 command-args에서만 추출(전체 grep 아님)하므로
# SKILL.md의 예시 링크가 섞여 들어오지 않습니다. 같은 세션에서 다른 issue로 /divebug를
# 다시 실행하면 최신 issue로 자동 전환됩니다.
# command-args는 전체 URL과 숫자만 있는 issue 번호(`/divebug 953`)를 모두 지원합니다.
# 번호만 있을 때는 git remote에서 owner/repo를 로컬로 해석하며 네트워크 요청을 보내지 않습니다.
#
# 요약문은 issue별 sidecar 파일 /tmp/divebug-summary-<N>.txt에서 읽으며,
# skill이 Phase 1에서 한 줄로 기록합니다. transcript grep이 아닌 파일 기반이므로
# SKILL.md 지시문 본문이 상태 표시줄에 노출되지 않습니다. sidecar가 없으면 링크 줄만 표시합니다.
#
# jq가 필요합니다. jq가 없거나 transcript를 읽을 수 없거나 현재 세션에 /divebug가 없으면
# 조용히 종료합니다(빈 상태 표시줄).
command -v jq >/dev/null 2>&1 || exit 0

input=$(cat)

# 0번째 줄: 사용자 전역 상태 표시줄(현재 로그인 이메일 / 모델 / 디렉터리).
# 프로젝트 statusLine이 전역을 덮어쓰므로 여기서 직접 한 번 호출합니다.
# 전역 스크립트가 없는 기여자는 건너뛰며 아래 동작에 영향을 주지 않습니다.
global_sl="$HOME/.claude/statusline.sh"
if [ -f "$global_sl" ]; then
  printf '%s' "$input" | bash "$global_sl" 2>/dev/null && printf '\n'
fi

tp=$(printf '%s' "$input" | jq -r '.transcript_path // empty' 2>/dev/null)
cwd=$(printf '%s' "$input" | jq -r '.cwd // .workspace.current_dir // empty' 2>/dev/null)
[ -n "$tp" ] && [ -f "$tp" ] || exit 0

# 가장 최근 /divebug 인자 원문.
args=$(grep -E 'command-name>[^<]*divebug' "$tp" 2>/dev/null \
  | tail -1 \
  | sed -nE 's/.*command-args>[[:space:]]*([^<]*)<.*/\1/p')
[ -n "$args" ] || exit 0

# 인자 형태 1: 전체 issue URL — repo와 issue 번호를 모두 추출.
url=$(printf '%s' "$args" \
  | grep -oE 'https://github\.com/[A-Za-z0-9._-]+/[A-Za-z0-9._-]+/issues/[0-9]+' \
  | tail -1)

if [ -n "$url" ]; then
  repo=$(printf '%s' "$url" | sed -nE 's#https://github\.com/([^/]+/[^/]+)/issues/[0-9]+#\1#p')
  issue_n=$(printf '%s' "$url" | grep -oE '[0-9]+$')
else
  # 인자 형태 2: 숫자만 있는 issue 번호(`/divebug 953` 또는 `/divebug #953`).
  # owner/repo는 origin remote URL에서 로컬로 해석하며 네트워크 요청을 보내지 않습니다.
  issue_n=$(printf '%s' "$args" | grep -oE '(^|[^0-9])#?[0-9]{1,7}([^0-9]|$)' \
    | grep -oE '[0-9]+' | head -1)
  [ -n "$issue_n" ] || exit 0
  [ -n "$cwd" ] || exit 0
  # 2단계 처리: 끝의 .git / 슬래시를 먼저 제거한 뒤 owner/repo를 추출합니다.
  # BSD sed는 비탐욕 수량자(`+?`)를 지원하지 않아 한 번에 작성하면 macOS에서 RE 오류가 발생합니다.
  repo=$(git -C "$cwd" remote get-url origin 2>/dev/null \
    | sed -E 's#\.git$##; s#/$##' \
    | sed -nE 's#^(git@github\.com:|https://github\.com/)([^/]+/[^/]+)$#\2#p')
  [ -n "$repo" ] || exit 0
  url="https://github.com/${repo}/issues/${issue_n}"
fi

summary_file="/tmp/divebug-summary-${issue_n}.txt"

# sidecar가 아직 없을 때의 폴백: Phase 1에서 한 줄 요약을 쓰기 전(또는 링크만 던진 경우)
# 해당 줄이 비어 있게 됩니다. 따라서 gh로 issue TITLE을 한 번 가져와 같은 sidecar 파일에 캐시합니다
# (이후 렌더링에서는 파일만 읽고 네트워크를 다시 타지 않음).
# title은 gh의 구조화된 --json에서 가져오므로 SKILL.md 예시 문구가 섞이지 않습니다.
# gh 실패(오프라인/미로그인) 시 파일을 생성하지 않고 링크 줄만 표시한 뒤 다음 렌더링에서 재시도합니다.
if [ ! -s "$summary_file" ] && command -v gh >/dev/null 2>&1; then
  title=$(gh issue view "$issue_n" --repo "$repo" --json title --jq '.title' 2>/dev/null)
  if [ -n "$title" ]; then
    # 원자적 쓰기: 동시 렌더링 시 절반만 쓰인 파일을 읽지 않도록 방지.
    tmp="${summary_file}.tmp.$$"
    printf '%s\n' "$title" > "$tmp" 2>/dev/null && mv -f "$tmp" "$summary_file" 2>/dev/null
  fi
fi

# 첫 번째 줄: 초록색 버그 요약 한 줄. 여러 줄로 상태 표시줄이 깨지지 않도록 첫 줄만 사용합니다.
if [ -s "$summary_file" ]; then
  summary=$(head -1 "$summary_file" 2>/dev/null)
  # ESC[32m … ESC[0m = 초록색; 끝의 줄바꿈으로 URL을 두 번째 줄에 단독 배치.
  [ -n "$summary" ] && printf '\033[32m🐛 %s\033[0m\n' "$summary"
fi

# 두 번째 줄: 클릭 가능한 issue 링크.
# OSC 8 하이퍼링크: ESC ] 8 ; ; <url> BEL <text> ESC ] 8 ; ; BEL
printf '\033]8;;%s\a🔗 %s\033]8;;\a' "$url" "$url"
