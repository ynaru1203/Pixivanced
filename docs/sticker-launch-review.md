# Sticker 출시 리뷰 (2026-09-15)

## 대상

launch-review의 local 모드에 따라 이번 sticker 변경 사항을 검토했습니다. Android 공용 다운로드/로컬 로딩 컴포넌트, 채팅 메시지, 광장 반응, `pixshaft-api`의 카탈로그 및 반응 API, `shaft-api-v2`의 채팅 프로토콜 및 데이터베이스 마이그레이션을 포함합니다. 다른 세션의 백그라운드, 추천, 백업 등의 변경 사항은 제외했으며, Pixiv 작품 댓글은 연동하지 않습니다.

## 수정 완료

1. `app/src/main/java/ceui/pixiv/sticker/StickerRepository.kt:150`: 새 리소스가 이미 준비된 뒤 이전 Glide 요청이 실패하면 새 Ready 상태를 덮어쓰는 문제가 있었습니다. 이전 generation을 사전에 거부하고, `compareAndSet`으로 해당 요청이 읽은 상태만 수정하도록 변경했습니다.
2. `app/src/main/java/ceui/pixiv/sticker/StickerRepository.kt:55`, `StickerStore.kt:161`: 패널을 반복해서 열 때마다 모든 ZIP과 압축 해제 파일의 SHA/CRC를 다시 읽어 불필요한 디스크 읽기가 발생했습니다. 최초 전체 검증 후 파일 매니페스트를 기록하고, 이후에는 IO 스레드에서 파일 및 마커의 존재 여부, 크기, 수정 시간만 검증하며 변경 시에만 전체 복구를 수행하도록 개선했습니다.
3. `app/src/main/java/ceui/pixiv/sticker/StickerImageView.kt:37`: 다운로드 진행률 갱신 시 마운트된 모든 이미지를 반복해서 정리하고, 메모리 캐시를 비활성화해 목록 스크롤 복귀 시 재디코딩이 발생했습니다. Ready 변경만 관찰하고 버전과 리소스 크기가 포함된 메모리 캐시 키를 사용하도록 수정했습니다.
4. `app/src/main/java/ceui/pixiv/sticker/StickerPicker.kt:87`: `WitDialogBuilder`가 콘텐츠 `LayoutParams`를 재설정해 그리드 높이가 원본 `LayoutParams`에 의존할 수 없었습니다. 콘텐츠 컨테이너가 측정 단계에서 높이를 제한하도록 수정했으며, 좁은 화면, 라이트/다크 테마, 2배 글꼴 크기에서 Ready/Failed 전환을 검증했습니다.
5. `app/src/main/java/ceui/pixiv/sticker/StickerModelLoader.kt:17`: View의 물리 픽셀 기준으로 ZIP 리소스를 선택하면 고해상도 기기의 선택기에서 큰 리소스를 사용하게 됩니다. 명시적 `resourceSize`로 변경해 선택기/광장 작은 이미지는 64 ZIP을, 채팅 메시지는 128 ZIP을 사용하며 View 크기와 무관하게 동작하도록 수정했습니다.

## 확인된 핵심 경로

- Tokyo는 JSON만 반환하며, 공개 카탈로그 URL은 COS `public/stickers`를 가리키고 Tokyo ZIP 경로는 404를 반환합니다.
- 4개의 ZIP은 익명으로 전체 다운로드하여 길이 및 SHA-256을 검증했으며, `animation/pkg-128.zip`이 포함됩니다.
- 모든 ZIP은 유지되며 `downloaded.json`과 `extracted.json`을 각각 기록한 뒤 마지막에 `ready.json`을 기록합니다. 중단, 체크섬 불일치, ZIP 경로 이탈, 압축 해제 파일 누락 시 Ready로 진입할 수 없으며, 재시도 시 검증된 ZIP을 재사용합니다.
- Glide는 `LocalSticker`만 수신하며, 전용 Fetcher가 로컬 파일 스트림과 `DataSource.LOCAL`을 반환하고 원격 폴백이 없습니다. `resourceList.url`은 패키지 내부 경로 매칭에만 사용됩니다.
- 64비트 sticker ID는 JS, WebSocket 및 SQLite에서 10진수 문자열로 유지되며, 카탈로그 응답은 원본 JSON을 유지하고 Android에서는 `Long`을 사용합니다. 채팅 Room 3→4 마이그레이션은 컬럼 추가만 수행합니다.
- 팝업을 닫으면 UI 관찰은 취소되지만 다운로드는 계속 진행되며, 채팅 콜백은 Fragment view 생명주기를 확인합니다.
- 주요 상태 로그는 `Sticker-System` 태그를 사용하며 정식 빌드에서도 유지됩니다. 각 등급 리소스를 처음 읽을 때 `source=LOCAL`, `resource_size` 및 파일 경로를 기록합니다.

## 배포

- Tokyo: `/home/ubuntu/pixshaft-api` 업데이트 및 `pixshaft-api` 재시작, Caddy 리로드 완료. 대상 파일 10개의 SHA-256이 로컬과 일치합니다.
- Tokyo 백업: `/home/ubuntu/stickers-deploy.oNU09k/before`.
- 채팅은 기존 토폴로지에 따라 shaft-v2의 `/root/shaft-api-v2`에 배포했으며, 파일 5개의 SHA-256이 로컬과 일치합니다. 백업은 `/root/shaft-stickers.SvZCCr/before`입니다. 이 서비스는 ZIP 다운로드를 담당하지 않습니다.
- PM2 두 서비스 모두 온라인 상태이며, 카탈로그 공개 요청 200, 알 수 없는 타입 `{}` 반환, ZIP 경로 404를 확인했습니다.

## 검증 기록

- `pixshaft-api` 관련 테스트 10개 통과; Tokyo 스테이징 디렉터리 실행 3개 통과, Caddy 설정 검증 통과.
- `shaft-api-v2` 로컬 및 원격 각 2개 테스트 통과(임시 SQLite 재오픈 후 히스토리 조회 포함).
- 최종 리소스 크기 버전: Android 컴파일, APK 빌드 및 관련 단위 테스트 61개 통과; Pixel 8에 설치 및 실행 완료.
- 최종 버전 전체 lint 실행 완료: 기존 `MissingTranslation` 189건 외에 sticker 파일에는 lint 오류가 없습니다. 변경 범위 외 번역은 확장하지 않았습니다.
- Pixel 8(`37261FDJH004FJ`) 최초 전체 다운로드 134,101,508바이트 약 19초 소요 후 `gate_ready`(4개 패키지, 2,159개 스티커) 및 `panel_open` 확인.
- 실기기 디스크 확인: ZIP 4개, 다운로드 마커 4개, 압축 해제 마커 4개, 전체 준비 마커 1개 확인, `.part`/`.tmp` 잔여 파일 없음.
- 사용자 후속 요청에 따라 분할 커밋 및 푸시 완료; 배포 상태는 커밋 내용과 일치하게 유지했습니다.

- 최신 버전 실기기 광장 진입점 및 애니메이션 리소스 표시 정상; 최초 64 리소스 파싱 로그는 `files/emoji/64/customized/drool.png`, `source=LOCAL`을 가리킵니다.
- 동일 프로세스 내 반복 열기: 15,926개 파일 및 마커 검증 약 202 ms, `gate_reused` 후 `panel_open` 확인, 중복 다운로드 없음.
- 최신 버전 실기기 채팅 히스토리 스티커 파싱 로그는 `files/emoji/128/flags/1f1eb-1f1f0.png`, `source=LOCAL resource_size=128`을 가리키며, 이번 실행에서 `FATAL EXCEPTION`은 발견되지 않았습니다.
