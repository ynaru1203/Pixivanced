# Pixivanced 이미지 소스 전환(issue #865) — 엔지니어링 노트

> **상태**: 기반 코드 커밋 완료 + 유닛 테스트 26개 전체 통과; **미연결(Not wired)**. 작업을 이어갈 때 이 문서를 먼저 읽으세요.
>
> 관련 문서: `docs/direct-connect.md`(본 작업과 강한 상호 배타적 관계가 있음, 아래 참조).

## 배경

[issue #865](https://github.com/CeuiLiSA/Pixiv-Shaft/issues/865)는 이미지 도메인을 전환 가능한 host로 추상화할 것을 요구합니다:

- 기본 Pixiv 공식(`i.pximg.net` / `s.pximg.net`)
- Pixiv Cat(`i.pixiv.cat`만 해당; `s.pixiv.cat`은 존재하지 않으므로 미러 모드에서 `s.pximg.net`은 원본 유지, [#1152](https://github.com/CeuiLiSA/Pixiv-Shaft/issues/1152) 참조)
- 커스텀 리버스 프록시(사용자가 전체 prefix 입력, 예: `https://your.proxy[/optional/path]`)

동기: 일부 네트워크 환경에서는 No-SNI 직접 연결로 `i.pximg.net`에 접속할 때 체감 속도가 좋지 않으며(특히 GIF), 자체 구축한 리버스 프록시나 pixivcat이 더 빠릅니다. `Settings.java`에는 실제로 `usePixivCat` 필드(line 126)가 있지만 **소비자(consumer)가 전혀 없는** 상태입니다. 이번 작업에서 이 기술 부채도 함께 정리합니다.

## 구현된 기반 코드

| 파일 | 역할 |
|---|---|
| `app/src/main/java/ceui/lisa/http/ImageHostManager.kt` | 추상화 본체(~95줄), `object` 싱글톤 |
| `app/src/test/java/ceui/lisa/http/ImageHostManagerTest.kt` | 26개 경계 케이스 테스트 |

**설계 핵심:**

- `enum Mode { PIXIV, PIXIV_CAT, CUSTOM }` + 두 개의 `@Volatile` 상태: `mode`와 `customHost`. **순수 메모리 상태**이며 Settings 영속성에는 손대지 않음(연결 시 `Shaft.onCreate`에서 주입)
- `rewrite(url): String` —— 유일한 URL 재작성 진입점. `i.pximg.net` / `s.pximg.net`을 인식할 때만 변경하며, 그 외 host, 빈 문자열, 파싱 실패 시에는 모두 원본 그대로 반환(방어적 처리)
- `requiresStandardClient(): Boolean` —— `Shaft.onCreate`용 프로브(probe). 비-PIXIV 모드에서는 반드시 표준 OkHttp를 강제해야 함(directConnect의 SSL/DNS/SNI bypass 우회)
- **rewrite는 store 시점이 아니라 load 시점에 적용**: 데이터 모델에는 여전히 원본 pximg URL을 저장함. 공유 / URL 복사 시 원본 값을 사용하여(보편적 접근성, 다른 사람에게 보내도 열 수 있음) 처리

`ImageHostManager.kt` 상단 KDoc에 전체 wiring 계획과 기본 가정이 작성되어 있어 단독으로 읽고 이해할 수 있습니다. 본 문서는 KDoc 외의 확장 자료입니다.

## direct-connect와의 상호 배타성 (필독)

`docs/direct-connect.md`에서 설명하는 "채널 2: No-SNI TLS"는 이미지 다운로드에 대해 세 가지 처리를 수행하며, **세 가지 모두 `i.pximg.net`에만 유효합니다**:

1. `HttpDns`가 `i.pximg.net`을 `210.140.139.134/133/131`로 하드코딩
2. `RubySSLSocketFactory`가 SNI를 생략(pximg 서버는 SNI를 요구하지 않지만, pixiv.cat / Cloudflare 리버스 프록시는 엄격히 검증함)
3. `TrustAllCertManager` + `hostnameVerifier((h, s) -> true)`로 전체 허용(커스텀 리버스 프록시 사용 시 보안 위험)

PIXIV_CAT / CUSTOM으로 전환할 때는 이 bypass 세트가 **모두 비활성화**되어야 합니다. 기반 코드에서는 이미 이를 `requiresStandardClient()` 프로브로 추상화해 두었으며, 연결 시 `Shaft.java:197`의 gate를 다음과 같이 변경합니다:

```java
if (sSettings.isDirectConnect() && !ImageHostManager.requiresStandardClient()) {
    // 기존 directConnect의 SSL / DNS / 프로토콜 오버라이드
}
```

## 연결(Wiring) 체크리스트 (12개 파일)

| # | 파일 | 수정 방법 |
|---|---|---|
| 1 | `app/src/main/java/ceui/lisa/utils/GlideUrlChild.java` | 생성자에서 `ImageHostManager.rewrite(url)` 호출 —— **한 곳 수정으로 ~85개의 `.load()` callsite 커버** |
| 2 | `app/src/main/java/ceui/lisa/download/IllustDownload.java` | `getUrl` (line 336), `getShowUrl` (line 376), ugoira zip URL (line 157) 세 곳의 return에 rewrite 래핑 |
| 3 | `app/src/main/java/ceui/lisa/activities/Shaft.java:197` | `isDirectConnect()` 블록 게이트 처리; 앱 시작 시 Settings 값을 `ImageHostManager`에 주입 |
| 4 | `app/src/main/java/ceui/lisa/utils/Settings.java` | 새 필드 `imageHostMode: Int` + `customImageHost: String` 추가; GSON에서 dead 필드 `usePixivCat` (line 126) 마이그레이션 |
| 5 | `app/src/main/java/ceui/pixiv/ui/settings/SettingsFragment.kt` 55-115줄 | 새 `TabCellHolder` 추가(line 102-112 `filter_invalid_bookmarks` 패턴 모방) + 커스텀 URL 서브 페이지 |
| 6 | `app/src/main/java/ceui/lisa/fragments/FragmentSettings.java` | **여전히 nav graph에 남아있는지 먼저 확인**; 남아있다면 동일한 UI 진입점 추가 |
| 7 | `app/src/main/java/ceui/lisa/activities/OutWakeActivity.java:121` | host 검사 `contains("i.pximg.net")` → `i.pixiv.cat`과 `customHost` 추가; 헬퍼 `isPixivImageHost(uri)` 추출 권장 |
| 8 | `app/src/main/res/xml/network_security_config.xml` | cleartext domain에 `pixiv.cat` 추가; 커스텀 host는 문서상 https 요구 |
| 9 | `app/src/main/java/ceui/pixiv/ui/comic/reader/ComicBookmarksSheet.kt:78-82` | `GlideUrl(previewUrl, LazyHeaders…)` → `GlideUrlChild(previewUrl)` —— `GlideUrlChild`를 우회하는 두 곳 중 하나 |
| 10 | `app/src/main/java/ceui/pixiv/ui/comic/reader/ComicThumbsSheet.kt:77-81` | 위와 동일 |
| 11 | `app/src/main/res/values{,-en,-ja,-ko,-ru,-tr,-zh-rTW}/strings.xml` (총 7개) | 기존 `string_331`("PixivCat 프록시 사용")이 이미 6개 locale에 존재하며 `values-tr`에만 누락; `image_host_*` / `custom_host_*` 문자열 추가 |
| 12 | `app/src/main/AndroidManifest.xml` | **수정 불필요** —— `network_security_config`만 가리키며, google flavor manifest에도 host 관련 설정 없음 |

## 연결하지 않는 항목 (다음 작업 시 재조사 방지)

**Dead constants (정의되어 있으나 소비자 0개)**:

- `Params.HOST_NAME = "i.pximg.net"` (line 78)
- `Params.IMAGE_UNKNOWN` (line 99)
- `Params.HEAD_UNKNOWN` (line 100)

**equality 비교만 수행하며 `.load()`가 아님 —— 수정 안 함**:

- `GlideUtil.DEFAULT_HEAD_IMAGE`("기본 프로필 이미지인지" 판별용)
- `UserFollowingFragment.NO_PROFILE_IMG`(동일)

비교 시 전달되는 값은 원본 API URL(pximg)이므로 rewrite의 영향을 받지 않습니다.

**Dead UI 컴포넌트** (외부 caller 없음):

- `MultiImageView.java:207`(2016년 10월 TODO 주석)
- `NineAdapter.java:51`

**공유 / URL 복사 (13곳, 모두 원본 pximg 유지)** —— 설계상 연결하지 않음:

```
ShareIllust.java               ClipBoardUtils.java
FragmentIllust.kt:364          FragmentWebView.java:416-418
PixivFragment.kt:502 / :524    ArtworkV3Fragment.kt:548
DoneListV3Fragment.kt:191-194  NovelReaderV3Fragment.kt:553/871/882
OcrResultFragment.kt:74
```

이유: 다른 사람에게 공유하는 URL은 pximg여야 합니다(보편적으로 접근 가능). **추후 사용자로부터 "공유한 링크가 pixiv.cat 사용자 측에서 열리지 않는다"는 피드백이 들어오면 그때 옵션으로 추가하며, 현재는 하지 않습니다.**

**`HttpDns.java` / `RubySSLSocketFactory.java`** —— directConnect와 PIXIV가 모두 true일 때만 OkHttpClient에 장착되므로 gate 처리 후 자동으로 비활성화됩니다. **이 파일들은 수정할 필요가 없습니다.**

## 결정 대기 사항 (4가지)

| # | 결정 사항 | 현재 기반 코드의 기본값 | 권장안 |
|---|---|---|---|
| 1 | Custom URL 형태: 전체 prefix vs host-only | 전체 prefix(`https://my.proxy/pixiv` 같은 서브 경로 지원) | 전체 prefix 유지 |
| 2 | pixiv.cat 서브도메인 매핑: i+s 모두 매핑 vs i만 매핑 | i + s 모두 매핑 | 모두 매핑 유지(프로필 이미지/플레이스홀더 포함) |
| 3 | directConnect 상호 배타 UX: 자동 해제 vs 비활성화(gray out) | 강제하지 않음(프로브는 `requiresStandardClient`만 노출) | 자동 해제가 더 명확함 |
| 4 | 구버전 `FragmentSettings.java`의 도달 가능 여부 | 미확인 | 연결 전 `grep -rn FragmentSettings app/src/main` + `nav_graph` 확인 |

## 다음 단계

순서대로 진행:

1. 위 4가지 결정 사항 확정
2. 연결 PR 생성: 먼저 파일 1~4(핵심 재작성 + 설정 + 상태 주입) 수정 후 기존 유닛 테스트 실행
3. 파일 5~10(UI + 예외 케이스) 수정 후 `PIXIV` / `PIXIV_CAT` / `CUSTOM` 세 가지 모드를 각각 한 차례씩 수동 테스트
4. 파일 11(`strings`) + 12(manifest 검증)
5. `network_security_config.xml` 수정 후 전체 release build를 한 번 실행하여 cleartext / TLS 동작 정상 여부 확인
6. 연결이 완료되면 `ImageHostManager.kt` 상단의 "NOT WIRED YET" 안내 문구 제거

## 전체 callsite 목록 재생성 명령

```bash
# 모든 .load() callsite
grep -rn "\.load(" --include="*.kt" --include="*.java" --exclude-dir=build app/src/main

# GlideUrlChild 생성자 호출부 (Java new + Kotlin 직접 생성)
grep -rn "GlideUrlChild(\|new GlideUrlChild" --include="*.kt" --include="*.java" --exclude-dir=build app/src/main

# 하드코딩된 pximg / pixiv.cat 리터럴 (Params.java의 대용량 sample JSON 및 LofterAdapter 주석 제외)
grep -rn "pximg\|pixiv\.cat" --include="*.kt" --include="*.java" --include="*.xml" --exclude-dir=build app/src/main \
  | grep -v "Params\.java:1[2-9][0-9]\|Params\.java:[2-3][0-9][0-9]\|LofterAdapter"
```

**정확한 분류** (본 문서 작성 시점 기준):

- 분류 A1 (직접 `GlideUrlChild(...)`): ~24곳 → 생성자를 통해 자동 처리
- 분류 A2 (`GlideUtil.xxx()` 경유 간접 호출): ~52곳 → 생성자를 통해 자동 처리
- 분류 B (`GlideUrlChild` 우회): 4곳 → 명시적 수정 필수(2개 ComicSheet + `IllustDownload` 3개 return point)
- 분류 C (dead / 비이미지 / `ViewModel.load` 등): ~15곳 → 건너뜀
- 분류 D (dead 상수): 5곳 → 건너뜀

총 12개 수정 파일, 85개 이상의 호출 지점 중 직접 코드를 손대야 하는 파일은 6개뿐일 정도로 기반 코드가 레버리지 효과를 극대화했습니다.
