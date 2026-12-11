# 광장: 연결된 작품을 게시글 media로 표시

2026-09-17. 게시글에 일러스트 / 만화가 연결된 경우, 작품의 페이지 이미지가 목록과 상세 화면에서 9칸 그리드(3×3)로 표시되며 규칙은 단 하나입니다.

- **작성자가 이미지를 업로드하지 않은 경우** → 연결된 작품의 페이지(최대 9페이지)를 media 9칸 그리드에 채우고, 인용 캡슐은 그대로 유지합니다. 페이지를 탭하면 작품 페이지로 이동합니다.
- **작성자가 이미지를 업로드한 경우** → 업로드한 이미지만 표시하고, 연결된 작품은 캡슐만 남깁니다. 업로드 이미지는 작성자가 직접 선택한 표시 콘텐츠이므로 최우선 순위를 가집니다.

## 데이터 출처: 게시글에 함께 실리는 object extensions, 원본 재조회 없음

게시글 작성 시 `PlazaComposeViewModel`이 작품의 Illust JSON을 `objectExtensions.illust`로 함께 제출하며(`CreatePost.objectExtensions`), 서버에서 화이트리스트 프로젝션 후 게시글과 함께 반환합니다(`PlazaPost.objectExtensions`).
독자 화면에 표시할 때는 **더 이상 `objectId`로 `v1/illust/detail`을 조회하지 않으며**, `ObjectPool`에도 넣지 않습니다. 서버 측 세부 사항은 `pixshaft-api`의 `docs/plaza-object-extensions.md`를 참고하세요.

- 작품 출처: 먼저 `ObjectPool`에 있는 전체 버전을 가져오고(작품 페이지의 「광장에 공유」에서 진입 시 요청 0회), 없으면 `fetchFullIllustDetail`을 1회 호출합니다. 가져올 수 없는 경우(오프라인 / 삭제됨 / medium 이미지 URL 없음)에는 캡슐만 전송하며 게시글 작성을 차단하지 않습니다.
- 파싱 결과는 ViewModel 메모리에만 1부 캐시합니다(전체 작품 JSON은 100 KiB를 넘을 수 있으므로 `SavedStateHandle`에 넣지 않음). 동일 인용의 재시도 시 같은 데이터를 전송하며, 프로세스 종료 후 재시도 시에는 다시 파싱합니다. 서버는 확장 필드를 멱등성 해시에 포함하지 않으므로 409가 발생하지 않습니다.
- 클라이언트는 데이터를 자르지 않습니다: `Illust.plazaExtensions()`가 app-api의 Illust를 그대로 첨부합니다(medium 이미지 URL이 없을 때만 미첨부). 화이트리스트 프로젝션은 모두 서버에서 수행하며(caption / 북마크·팔로우 상태 제거, 앞 9페이지 및 40개 tag로 제한, pximg 이미지 URL만 허용), 게시글 요청 본문 상한은 2 MiB입니다.
- `illust` / `manga`만 포함되며, `novel` / `user`는 기존처럼 캡슐만 표시합니다.

## 이미지는 COS에 저장되지 않으며 Pixivanced를 거치지도 않음

저장되는 것은 JSON뿐입니다. 페이지 이미지 주소는 `i.pximg.net`의 https 주소이며, 각 독자는 `GlideUrlChild`를 통해 자신의 pixiv 이미지 파이프라인(Referer 및 이미지 소스 재작성 포함)을 타고 Glide 로컬 디스크 캐시만 사용합니다. 업로드 이미지는 기존처럼 `PlazaMediaUrl`의 서명된 COS 주소를 사용하며, 두 방식 모두 `PostView.Tile`에서 동일한 9칸 그리드와 두 가지 이미지 로딩 모델로 동작합니다.

## 표시 세부 사항 (`PostView`)

- 9칸 그리드는 「`PlazaImage`만 인식」하던 구조에서 `Tile(key, width, height, url, blur, model, open)`으로 추상화했습니다. 업로드 이미지 key에는 `viewerUid`와 `mediaId`가 포함되고, 연결된 페이지 key는 `work:<id>:<page>`입니다. key / 크기 / 블러 여부가 변하지 않으면 `ImageView`와 진행 중인 요청을 재사용하며, url이 변경되었고 요청이 이미 실패한 경우에만 재전송합니다(서명 순환 관련 기존 로직은 유지).
- 단일 페이지는 `large`(600×1200)를 사용해 작품의 가로세로 비율에 맞춰 채우고, 다중 페이지는 `medium` 정사각형 칸을 사용합니다.
- 블러 처리는 작품 피드의 규칙(`IllustMuteStore.isMuted` / `IllustNovelFilter.shouldBlurAi`)을 그대로 따르며, 추가로 R-18 작품에도 모자이크/블러를 적용합니다. 광장은 모든 계정이 공유하는 공개 피드이므로 pixiv 계정 측의 R-18 설정에만 의존할 수 없기 때문입니다. 블러는 `IllustStaggerRenderer`와 동일한 `BlurTransformation(25, 3)`을 사용하며 Glide cache key에 포함됩니다.
- 디스크 스냅샷 검증(`PlazaRepository.restorePage`)에 `objectExtensions.illust.id > 0` 조건이 추가되었습니다.

## 검증

- `pixshaft-api`: `npm test` 322개 항목 모두 통과(신규 3건: 프로젝션 / 거부 케이스 / 증분 마이그레이션; `media-http`의 용량 단언은 게시글 작성 라우트 64 KiB 완화에 맞춰 함께 업데이트).
- `app`: `testGithubDebugUnitTest --tests 'ceui.pixiv.plaza.*'` 104개 항목 모두 통과(신규 `PlazaLinkedWorkTest` 3건, `PostView` 연결 페이지 렌더링 1건, 게시글 작성 첨부 / 재시도 재사용 / 소설 미첨부 / 오프라인 폴백 1건).
- 미수행: 실기기 비교 확인, androidTest(`compileGithubDebugAndroidTestKotlin`은 변경 전부터 `PlazaReplyComposerTest` / `PlazaFigmaRenderTest`의 `dp` import 누락으로 통과하지 않았으며 이번 변경과 무관).
