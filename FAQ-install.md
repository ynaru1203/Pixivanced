## 설치 불가 - 일반 해결 방법

1. 충돌을 방지하기 위해 기존 버전의 앱을 먼저 삭제하세요. 예를 들어 이전에 다른 경로(예: Google Play 또는 기존 Pixiv-Shaft)에서 설치한 앱이 있다면 삭제한 뒤 GitHub 버전을 설치하세요.
2. 다시 설치를 시도하세요.
3. 삭제 후에도 설치에 실패하면 다른 버전이 완전히 제거되었는지 다시 확인하세요.
4. 위 내용을 모두 확인한 후에도 해결되지 않으면, 본인 책임 하에 2단계(아래)를 진행하세요.

## 설치 불가 - 2단계 (본인 책임 하에 진행)

1. 일반 해결 방법으로 해결되지 않았는지 확인한 후에만 아래 단계를 진행하세요.
2. 아래 과정에서는 `adb`를 사용합니다. **`adb` 사용에 따른 위험은 본인이 부담해야 합니다.**
3. 스마트폰의 개발자 옵션을 활성화하세요. (방법은 사용 중인 기기에 맞게 검색하여 확인하세요.)
4. 개발자 옵션에서 "USB 디버깅"을 찾아 활성화하세요.
5. **"USB 디버깅" 활성화에 따른 위험은 본인이 부담해야 합니다.**
6. PC에서 [SDK Platform Tools](https://developer.android.com/studio/releases/platform-tools#downloads "SDK Platform Tools")를 다운로드하세요.
7. (이하 Windows PC 기준)
8. 압축을 풀고 `adb.exe`가 있는 위치를 찾으세요.
9. 해당 폴더에서 `PowerShell` 또는 `cmd`를 여세요. (파일 탐색기 상단 주소창에 `powershell`을 입력해 열 수 있습니다.)
10. **"USB 디버깅" 사용에 따른 위험은 본인이 부담해야 합니다.**
11. USB 케이블로 PC와 스마트폰을 연결하세요. 필요시 파일 전송(MTP) 모드를 선택하세요.
12. 스마트폰 팝업에서 USB 디버깅을 허용하세요. (보안을 위해 "항상 허용" 체크는 해제하는 것을 권장합니다.)
13. `PowerShell`에서 `.\adb devices`를 입력해 연결을 확인하세요. `List of devices attached` 아래에 기기 한 줄이 표시되어야 합니다.
14. 아래 명령어를 입력해 앱을 완전히 제거하세요:
    - Pixivanced 제거: `.\adb uninstall "com.pixivanced.app"`
    - 기존 Pixiv-Shaft 제거(설치된 경우): `.\adb uninstall "ceui.lisa.pixiv"`
15. 스마트폰에서 [이 저장소의 Latest Release](https://github.com/ynaru1203/Pixivanced/releases/latest "Latest Release") 또는 원하는 버전을 여세요.
16. `Assets` 섹션을 펼쳐 APK 파일(예: `app-release.apk`)을 다운로드하세요.
17. 다운로드가 완료되면 설치하세요.
18. 설치가 정상 완료되었는지 확인한 뒤 PC의 `PowerShell`/`cmd`를 닫고 USB 케이블을 분리하세요.
19. "USB 디버깅"을 끄고, 필요시 "USB 디버깅 권한 취소"를 눌러 확인하세요.
20. 개발자 옵션 메뉴 상단에서 개발자 옵션을 끄세요.
