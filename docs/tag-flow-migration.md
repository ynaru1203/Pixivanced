# 태그 플로우 마이그레이션 (#1146)

기존 `flowlayout-lib`은 삭제되었습니다. 기존 V3 태그 플로우의 Flexbox 레이아웃 엔진과 테마 서피스를 재사용합니다.

- `WitTagFlowView`: `witstudio`에 위치하며, 항목, View, 테마, 이벤트 및 선택 상태만 다룹니다.
- `WitTagItem`: 안정적인 `key`, 원문, 번역문, 앞쪽 아이콘, 선택적 삭제 버튼을 포함합니다.
- `V3TagFlowView`: `app`에 위치하며, Pixiv 데이터 변환, 검색 및 태그 비즈니스 메뉴를 담당합니다.
- `WitTagStyle`: 북마크 필터의 수동 레이아웃에서 이 스타일을 재사용하며, 포함/제외는 여전히 비즈니스 상태에 의해 구동됩니다.

| 기존 기능 / 비즈니스 | 새 진입점 |
| --- | --- |
| 자동 줄바꿈, 여백, RTL, 좌/중/우 정렬 | `flexWrap`, `FlexboxLayout.LayoutParams`, `justifyContent` |
| 커스텀 View (예: 고정 작성자 프로필 이미지) | `setItemViewFactory` 후 `setItems`; 내부 버튼은 자체 리스너 유지 |
| 데이터 새로고침 | `setItems`, 동일한 내용이면 View를 재생성하지 않음 |
| 단일 선택, 다중 선택, 개수 상한 | `maxSelectCount`: 0은 액션 모드, 1은 단일 선택, -1은 무제한, 그 외 양수는 상한 |
| 사전 선택, 선택 해제, 선택 알림 | `setSelectedKeys`, `selectedKeys`, `onSelectionChanged` |
| 선택 상태 복원 | View 계층에서 저장; 데이터 도착 전 복원 지원, 재정렬 시 key 추적, 항목 삭제 시 선택 동기화 해제 |
| 클릭, 롱클릭, 삭제 | 독립 item 리스너; 소비되지 않은 롱클릭은 선택 상태를 추가로 전환하지 않음 |
| 검색 입력 편집 | 기존 본문/× 히트 로직; 태그 재구성 시 에디터 마운트, 선택 영역, composing 및 키보드 상태 유지 |
| 접기 개수, 끝부분 액션 | `maxTags`, `overflowActionText`, `onOverflowClick` |
| 테마 변경 | V3Palette 다시 읽기; 재마운트, 설정 변경 또는 `refreshTheme` 시 동일 데이터 새로고침 |

비즈니스 진입점에는 검색 홈, V2 작품 및 작성자 페이지, 소설 북마크, V3 상세, 일반 소설 카드 및 시리즈 소설 카드가 포함됩니다.
V2 작품의 태그 편집은 실제 끝부분 액션으로 변경되었으며, 스냅샷은 여전히 복사만 허용하고 편집이나 온라인 메뉴를 제공하지 않습니다.
고정 태그는 기존 일러스트 미리보기를 유지하며, 소설/검색처럼 일러스트가 없는 경우 태그 메타데이터를 저장해 롱클릭 시에도 공식 번역명을 읽을 수 있습니다.
메뉴를 열 때 네트워크를 미리 가져오지 않으며, 공식 번역문이 없을 때는 능동 번역 기능을 유지하고 번역문을 위조하지 않습니다.

회귀 테스트: `WitTagFlowViewTest`(선택, 복원, 삭제, 레이아웃, 테마), `TagChipClickTest`,
`TagEditorStateTest`, `SearchChipEditingTest`(입력창), `AuthorTagMenuTest`
(공유 메뉴, 번역문 색상, 고정, 작성자 라우팅 및 스냅샷). Android 28/35, 라이트/다크 모드, 좁은 화면, RTL 및 큰 글꼴을 커버합니다.
