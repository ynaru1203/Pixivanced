# 스티커 다운로드, 준비 상태 및 로컬 표시

채팅과 광장(Square)이 이 시스템을 공용으로 사용합니다. Pixiv 작품 댓글은 계속해서 자체 emoji/stamp 구현을 사용합니다.
데이터 프로토콜은 fived/Weaver의 `stickers-version`, `stickers?type=`,
`pkgList`, `groupList`, `stickerId`, `media.resourceList`를 그대로 따릅니다.

## 데이터 흐름

```mermaid
flowchart LR
  A[스티커 진입점 열기] --> B[로컬 완료 마커 및 파일 확인]
  B -->|미준비| C[Tokyo에서 버전 및 카탈로그 JSON 조회]
  C --> D[SHA-256 기준으로 GitHub Release에서 ZIP 4개 전체 다운로드]
  D --> E[길이 및 SHA-256 검증]
  E --> F[안전한 압축 해제 및 파일별 CRC 검증]
  F --> G[전체 완료 마커 기록]
  B -->|무결성 확인 및 변경 없음| H[스티커 패널 표시]
  G --> H
  H --> I[LocalSticker ModelLoader]
  I --> J[로컬 파일 스트림]
```

API는 `https://api.pixshaft.com/f/v1/stickers-version`과
`https://api.pixshaft.com/f/v1/stickers?type=customized|static|animation`입니다.
`pkgList.url`은 구형 클라이언트 프로토콜 및 로컬 카탈로그의 식별 필드로 기존 COS 주소를 계속 유지합니다.
신규 버전은 이 주소를 요청하지 않고 `StickerDownloadSource`를 통해 `pkgList.sha256`을 다음 경로로 매핑합니다:

```text
https://github.com/CeuiLiSA/Pixiv-Shaft/releases/download/sticker-assets/<sha256>.zip
```

다운로드는 GitHub에서 `release-assets.githubusercontent.com`으로의 HTTPS 리다이렉트를 허용하며, 각 홉(hop)마다
도메인과 프로토콜을 검사합니다. COS로 폴백하지 않습니다. `size`, SHA-256 및 압축 해제 CRC 검증은 계속 적용됩니다.
Tokyo는 작은 크기의 JSON만 반환하며 ZIP 바이트를 저장하거나 중계하지 않습니다.

카탈로그, 리소스 버전, 디스크 generation 및 패키지 SHA-256은 소스 변경으로 인해 바뀌지 않으며, 이미 설치된 리소스는 그대로 재사용합니다.
누락되거나 손상된 패키지는 GitHub에서 복구합니다. 구버전은 계속 COS에서 다운로드하며, 사용자가 업데이트한 후 새 다운로드 시에만 GitHub로 전환됩니다.
구버전의 도메인 검증이 실패하지 않도록 기존 COS 객체를 직접 삭제하거나 기존 API의 URL을 GitHub로 바꾸지 마세요.

## GitHub 리소스 배포

[리소스 Release](https://github.com/CeuiLiSA/Pixiv-Shaft/releases/tag/sticker-assets)에는
원본 ZIP 4개(총 134,101,508 바이트)와 64비트 ID를 원형 그대로 보존한 카탈로그 스냅샷, 버전 및 체크섬 매니페스트가 저장됩니다.
ZIP 파일명은 전체 SHA-256으로 지정하고 첨부 파일 라벨에 원본 경로를 표기하며, 카탈로그 스냅샷 이름에는 콘텐츠 버전 다이제스트를 포함합니다.
이 리소스 Release는 pre-release 상태를 유지하고 Latest로 마킹하지 않아 앱의 정식 버전 업데이트 감지에 영향을 주지 않습니다.

로컬 배포 명령(Python 3.11+ 및 로그인된 `gh` 필요):

```sh
python3 scripts/publish_sticker_assets.py \
  /path/to/fived-stickers /path/to/pixshaft-api/resources/sticker \
  /tmp/sticker-release --publish
```

`--publish`를 빼면 로컬에서만 파일을 준비합니다. 스크립트는 먼저 카탈로그 참조, ZIP 크기, SHA-256 및 CRC를 대조한 뒤
드래프트를 생성하고 업로드하여 GitHub 서버 측 다이제스트를 대조하며, 배포 후 모든 첨부 파일의 익명 전체 다운로드를 검증합니다.
재실행 시 다이제스트가 동일한 기존 첨부 파일은 건너뛰고 다른 내용으로 덮어쓰는 것을 거부하며, 전체 과정에서 COS를 읽거나 쓰지 않습니다.
향후 리소스를 업데이트할 때는 먼저 새로 추가된 SHA-256에 해당하는 ZIP을 이 Release에 배포하고 검증한 뒤 새 카탈로그를 배포하세요.
기존 ZIP은 유지하여 구버전 카탈로그를 가진 클라이언트도 여전히 리소스를 복구할 수 있도록 합니다. GitHub immutable releases가 활성화된 경우,
새 리소스를 위해 별도의 Release를 만들고 클라이언트의 `RELEASE_BASE`를 맞춰 조정해야 하며 기존 리소스를 덮어쓸 수 없습니다.

## 3계층 마커

앱 전용 `noBackupFilesDir/stickers`에 저장되므로 이미지 캐시 정리 시 함께 지워지지 않으며 Android 백업에도 포함되지 않습니다.

```text
stickers/
  catalog.json
  ready.json                       # 모든 패키지 완료 후 마지막으로 기록되는 generation
  packages/<ZIP SHA-256>/
    archive.zip                    # 다운로드 후에도 유지
    downloaded.json                # URL, 길이, SHA-256
    extracted.json                 # 패키지 SHA-256, 모든 압축 해제 파일의 경로/길이/CRC
    files/                         # ZIP 원본 디렉터리 구조 유지
```

`customized`와 `static`은 두 개의 ZIP을 공유하므로 다운로드 URL 기준으로 중복을 제거합니다. 64/128 두 가지 해상도를 모두 다운로드합니다.
모든 ZIP, 모든 압축 해제 마커, 참조되는 모든 로컬 리소스가 존재하고 검증에 성공한 경우에만 `ready.json`을 기록합니다.
복구/설치를 시작할 때는 먼저 전체 준비 마커를 닫습니다. 각 마커는 임시 파일, `fsync`, 동일 디렉터리 내 이름 변경(rename)을 통해 커밋합니다.
압축 해제 경로는 반드시 대상 디렉터리 내부여야 하며, 단일 파일 크기, 전체 압축 해제 바이트 수 및 항목 수를 제한하고 CRC를 검사합니다.

프로세스가 처음 리소스를 준비할 때는 ZIP SHA-256과 압축 해제 파일 CRC를 전체 검증합니다. 이후 진입점을 열 때마다 IO
스레드에서 모든 파일 및 마커의 존재 여부, 크기, 수정 시각을 확인합니다. 파일이 변경되지 않았으면 현재 프로세스에서 이미 검증된 결과를 재사용하여
수백 MB를 반복해서 읽는 것을 방지합니다. 파일이 누락되었거나 변경된 경우 재검증 및 복구를 수행합니다. 네트워크를 사용할 수 없을 때도 이미 저장된 완전한 카탈로그와
리소스는 검증을 거쳐 준비 상태로 진입할 수 있습니다. 실패한 패키지 재시도 시 이미 검증을 통과한 ZIP은 재사용합니다.

다운로드는 앱 스코프의 단일 작업에서 직렬로 관리됩니다. 채팅, 광장 또는 여러 번의 클릭 모두 동일한 작업에 합류합니다. 팝업을 닫아도
다운로드를 취소하지 않아 화면 회전이나 페이지 전환 시 반복 다운로드를 방지합니다. 패널은 상태를 관찰하다가 종료 시 관찰을 중단합니다. 로딩 중에는
진행률만 표시하고, 실패 시 원인과 재시도 버튼을 표시하며, Ready 상태일 때만 스티커 그리드를 구성합니다.

## Glide 및 메시지

Glide 입력은 `LocalSticker(stickerId, generation, resourceSize)`이며, 로컬 `ModelLoader`만 이를 처리할 수 있습니다.
Fetcher는 `DataSource.LOCAL` 파일 스트림을 반환합니다. `GlideUrl`로 변환하는 경로나 네트워크 폴백 로딩은 존재하지 않습니다.
선택기(Picker) 및 광장 반응 아이콘은 로컬 64 규격 리소스를 고정으로 읽고, 채팅 메시지는 로컬 128 규격 리소스를 고정으로 읽으며
View의 물리 픽셀 및 화면 밀도와 무관합니다. 캐시 키에는 리소스 generation과 리소스 크기가 포함되어 메모리 재사용을 허용하며, 중복되는 Glide 디스크 캐시는 비활성화합니다.
리소스 목록의 256 규격이 ZIP에 포함되지 않은 경우 이미 존재하는 128 규격을 선택하며, 해당 URL은 요청하지 않습니다.

채팅 WS/히스토리에 선택적 `sticker_id` 10진수 문자열을 추가합니다. 서버 SQLite는 TEXT를 사용하고 Android는
Long을 사용하여 JS 64비트 ID 정밀도 손실을 방지합니다. 채팅 Room 데이터베이스는 3→4 컬럼 추가 마이그레이션을 통해 히스토리를 보존합니다.
구버전 클라이언트는 여전히 `[贴纸]` 텍스트를 보게 됩니다. 광장에는 `reactions/stickers/{stickerId}`가 추가되었으며, 서버가
카탈로그 내 ID를 검증해 `stickerId`를 반환하면 클라이언트는 동일한 로컬 이미지 컴포넌트를 사용해 표시합니다.

## 진단

릴리스 빌드와 디버그 빌드 모두 Timber 디버그 스위치를 켜지 않아도 `Sticker-System` 로그를 출력합니다:

```sh
adb -s 37261FDJH004FJ logcat -v time -s Sticker-System
```

주요 이벤트: `prepare_start` / `prepare_join`, `metadata_start` / `metadata_complete`,
`versions`, `zip_check`, `download_start` / `progress` / `download_verified`,
`download_marker`, `extract_start` / `extract_verified` / `extract_reused`,
`gate_closed` / `gate_ready` / `gate_reused`, `panel_requested` / `panel_blocked` /
`panel_open`, `sticker_selected`, `installation_failed` / `local_file_failed`.
각 리소스 버전에서 64/128 규격을 처음 읽을 때 크기와 로컬 파일 경로를 포함한 `local_resource_resolved source=LOCAL`을 각각 기록합니다.
진행률 로그는 최대 2초에 한 번씩만 남기며, 오류는 예외와 파일 또는 스티커 ID를 보존하되 로그에 세션 자격 증명은 포함하지 않습니다.

## 선택기 컨테이너 및 스크롤

Post는 witstudio의 `WitBottomSheet`를 사용하여 Material의 드래그, 뒤로가기 및 중첩 스크롤을 재사용합니다. 채팅은 입력창 아래의 인라인 선택기를 사용하며, 기존 `BottomPanelCoordinator`의 키보드 전환, 뒤로가기 닫기, 메시지 영역 터치 시 접기 및 키보드 높이를 재사용합니다. 두 진입점 모두 로딩 게이트, 카테고리 및 로컬 리소스 그리드를 공유합니다.
모바일에서는 하단에 밀착되고 와이드 스크린에서는 최대 640dp입니다. 콘텐츠 높이는 제한되어 있으며 그리드가 자체적으로 스크롤됩니다. 스티커 sheet 표면에는 하단 안전 영역(safe area) 패딩을 두지 않고, `RecyclerView`의 bottom padding을 내비게이션 바/키보드 inset + 8dp로 설정하며 `clipToPadding=false`를 적용합니다. 스크롤 중 이미지가 제스처 영역을 지나갈 수 있으며 끝까지 내렸을 때 마지막 줄이 안전 영역 위에 온전히 멈춥니다.
카테고리는 소설 리더의 `bg_reader_segment_track` / `bg_reader_segment_option`을 그대로 재사용합니다. 42dp 트랙, 36dp 선택 블록이며 외부에 48dp 터치 영역(hit target)을 유지합니다. 너비는 텍스트에 맞게 타이트하게 잡히며 긴 텍스트일 경우 가로 스크롤됩니다. 선택 배경은 호스트 `colorPrimary`를, 텍스트는 `V3Palette.onPrimary`를 사용하여 Material 인디케이터 기본 tint를 피합니다. 제목은 표시하지 않으며 좌측 닫기 버튼과 우측 상단 카테고리가 같은 줄에 위치합니다.
동일 sheet에는 하나의 `RecyclerView`와 adapter만 생성하고, 카탈로그는 한 번만 정리하며, 세 카테고리의 스크롤 위치를 각각 저장합니다. 현재 탭을 중복 클릭해도 새로고침이 트리거되지 않습니다.
선택기를 닫을 때 관찰을 취소하고, 이미지가 화면을 벗어나면 즉시 Glide 요청을 정리하며, 마운트되지 않은 View는 이미지를 디코딩하지 않습니다. 각 셀은 48dp(8dp 내부 패딩, 이미지 약 32dp)이며 Pixel 8 기준 약 8열 6행으로 표시되고, 64 규격 로컬 리소스만 읽습니다.

선택기 테스트는 주야간 테마, 320dp 좁은 화면, 2배 글꼴 크기, Ready/Failed 게이트, 탭 adapter 재사용 및 중복 클릭 시 미갱신을 커버합니다. 네이티브 그래픽 엔진을 사용하여 4가지 테마의 선택 배경색이 호스트 주색상과 일치하는지, 기본 글꼴 크기에서 트랙이 48dp 터치 영역을 유지하며 전체 줄을 채우지 않는지 검증합니다.

채팅 메시지 스티커는 64dp로 표시되며 로컬 128픽셀 리소스를 계속 읽습니다. 양쪽 모두 스티커에 말풍선 배경, 그림자 및 내부 패딩이 없습니다. 인용(reply)이 포함된 경우 인용 블록만 테마 연한 배경과 가독성 있는 텍스트를 유지하며, 전송 상태와 롱클릭 동작은 기존과 동일하게 유지됩니다.

채팅 인라인 패널에는 닫기 줄, 드래그 핸들 또는 딤(scrim) 배경이 없으며 스티커 전송 후에도 펼쳐진 상태를 유지합니다. 내비게이션 바 여백은 기존 키보드 코디네이터가 전담하며 그리드에 IME inset을 중복 추가하지 않습니다. 패널을 숨기거나 페이지가 중지되면 콘텐츠 View를 제거하고 Glide 요청을 해제합니다. 동일 리소스 버전의 준비 상태 재확인 후 세 카테고리의 스크롤 위치를 재사용합니다.
