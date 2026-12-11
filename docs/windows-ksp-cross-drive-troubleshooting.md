# Windows 드라이브 간 빌드 트러블슈팅 가이드 (KSP AA Worker `different roots`)

> 적용 대상: Windows 환경에서 Pixivanced를 클론하거나 개발할 때, **프로젝트가 위치한 드라이브 문자와 시스템 드라이브(C 드라이브)가 서로 다른 경우**(예: 프로젝트가 `D:\`, `E:\`, `R:\` 등에 위치) 빌드 시 KSP 크래시가 발생하는 상황.

---

## 1. 문제 현상

Android Studio에서 빌드(Build / Run / Test)를 실행하거나 터미널에서 `./gradlew assembleDebug` 등의 컴파일 태스크를 실행할 때, Gradle 빌드가 Kotlin 심볼 처리 단계에서 실패하며 다음과 유사한 예외를 발생시킵니다.

```text
Execution failed for task ':app:kspGithubDebugKotlin'.
> A failure occurred while executing com.google.devtools.ksp.gradle.KspAAWorkerAction
   > this and base files have different roots: C:\Users\<Username>\.gradle\caches\9.1.0\transforms\...\jetified-okhttp3-integration-4.16.0-api.jar!\com\bumptech\glide\annotation\compiler\GlideIndexer_...class and R:\Pixivanced-1\app.
```

또는 명시적으로 다음 예외가 발생합니다.
```text
java.lang.IllegalArgumentException: this and base files have different roots: C:\... and R:\...
```

---

## 2. 근본 원인 분석 (Root Cause)

1. **KSP 2.x Analysis API 경로 상대화 결함**:
   - 프로젝트에서 KSP(Kotlin Symbol Processing)를 사용합니다. 어노테이션(Glide compiler / Room 등 어노테이션 프로세서가 생성한 코드나 transformed jar)을 처리할 때, KSP 2의 `KspAAWorkerAction`(Kotlin Analysis API 기반)이 내부적으로 `File.relativeTo(base)` 또는 가상 파일 시스템 경로 정규화 로직을 호출해 의존성 파일의 프로젝트 디렉터리 기준 상대 경로를 계산하려 합니다.
2. **Windows 다중 드라이브 루트(Roots) 제한**:
   - Windows 파일 시스템에서는 각 드라이브 문자(`C:`, `D:`, `R:` 등)가 독립적인 파일 시스템 루트(Root)입니다.
   - Java NIO와 Kotlin 표준 라이브러리는 **두 경로가 서로 다른 루트(Root)에 속할 경우 상대 경로를 계산할 수 없다**고 명시적으로 규정하고 있습니다. 이때 `pathA.relativeTo(pathB)`를 호출하면 즉시 `IllegalArgumentException("this and base files have different roots")`가 발생합니다.
3. **업스트림 공식 Issue**:
   - 이 문제는 Google KSP 공식 저장소에 알려진 장기 미해결 버그입니다: [google/ksp#1079](https://github.com/google/ksp/issues/1079) (중복 리포트는 [#2815](https://github.com/google/ksp/issues/2815) 참조). KSP 공식 측에서 Windows 드라이브 간 가상 경로 매핑을 근본적으로 리팩터링하기 전까지는, 프로젝트와 Gradle 캐시가 서로 다른 드라이브에 있으면 이 문제가 반드시 발생합니다.

---

## 3. 핵심 해결 원칙

> **프로젝트 소스 코드 디렉터리(Project Root)와 Gradle 사용자 홈 디렉터리(Gradle User Home / caches)는 반드시 동일한 Windows 드라이브(동일 Root)에 위치해야 합니다.**

---

## 4. 권장 해결 방법

### 방법 A: Android Studio에서 Gradle 사용자 홈 디렉터리 재지정 (가장 권장, IDE 개발 시 최우선)

프로젝트 코드나 시스템 전역 환경 변수를 수정할 필요 없이 IDE에서 Gradle 설정만 조정합니다.

1. Android Studio 설정 열기:
   - 메뉴바: `File` $\rightarrow$ `Settings` (단축키: `Ctrl + Alt + S`).
2. Gradle 설정 위치로 이동:
   - 왼쪽 트리 펼치기: `Build, Execution, Deployment` $\rightarrow$ `Build Tools` $\rightarrow$ `Gradle`.
3. **Gradle user home** 수정:
   - 기본값은 보통 시스템 드라이브 경로(예: `C:\Users\<사용자 이름>\.gradle`)입니다.
   - 이를 **프로젝트가 위치한 드라이브와 동일한 실제 물리 경로**로 변경합니다.
     - 프로젝트가 `R:\Pixivanced-1`에 있다면 `R:\.gradle` (또는 `R:\gradle-user-home`)을 입력합니다.
     - 프로젝트가 `D:\Projects\Pixivanced`에 있다면 `D:\.gradle`을 입력합니다.
4. `Apply` 및 `OK`를 클릭해 저장한 뒤, **Sync Project with Gradle Files**를 한 번 실행하고 다시 빌드합니다.

> 💡 **효과**: Android Studio가 Wrapper, 다운로드한 의존성 Jar 패키지, KSP transforms 캐시를 모두 프로젝트와 같은 드라이브 아래에 저장하므로 양쪽 드라이브 문자가 완전히 일치해 드라이브 간 예외가 근본적으로 사라집니다.

---

### 방법 B: `GRADLE_USER_HOME` 환경 변수 설정 (커맨드라인 / 스크립트 빌드)

터미널에서 `./gradlew assembleDebug`, 단위 테스트 또는 빌드 스크립트를 자주 실행하는 경우:

- **현재 터미널 세션에만 임시 적용**:
  - PowerShell:
    ```powershell
    $env:GRADLE_USER_HOME = "R:\.gradle"
    .\gradlew assembleGithubDebug
    ```
  - CMD:
    ```cmd
    set GRADLE_USER_HOME=R:\.gradle
    gradlew.bat assembleGithubDebug
    ```
- **시스템에 영구 적용**:
  - Windows `시스템 속성` $\rightarrow$ `고급 시스템 설정` $\rightarrow$ `환경 변수`를 엽니다.
  - `사용자 변수` 또는 `시스템 변수`에서 새로 만들기:
    - 변수 이름: `GRADLE_USER_HOME`
    - 변수 값: `R:\.gradle` (프로젝트가 위치한 드라이브의 실제 경로로 변경).
  - 최신 환경 변수를 읽도록 터미널이나 Android Studio를 재시작합니다.

---

### 방법 C: 프로젝트를 시스템 드라이브(C 드라이브)에 클론 (가벼운 기여자용 대안)

Gradle 전역 캐시 경로를 바꾸고 싶지 않고 C 드라이브 여유 공간이 충분하다면, 저장소를 C 드라이브 아래에 직접 클론해 개발할 수 있습니다.
```bash
cd C:\Users\<Username>\Projects
git clone https://github.com/ynaru1203/Pixivanced.git
```
프로젝트 소스 코드와 기본 `C:\Users\<Username>\.gradle`이 모두 `C:` 드라이브 루트 아래에 있으므로 이 문제가 자연스럽게 회피됩니다.

---

## 5. 주의 사항: 왜 「심볼릭 링크(mklink)」는 보통 통하지 않나요?

이 문제를 해결할 때 개발자들은 의존성을 다시 다운로드하는 시간을 아끼기 위해 심볼릭 링크를 만들려는 시도를 자주 합니다.
> 예: `R:` 드라이브에 `C:` 드라이브를 가리키는 심볼릭 링크 생성:
> `mklink /D R:\.gradle C:\Users\<Username>\.gradle`
> 그리고 Android Studio에서 Gradle user home을 `R:\.gradle`로 설정.

### 왜 이렇게 해도 여전히 오류가 날까요?
- **실제 경로 해석(Canonicalization) 메커니즘**:
  JVM 하부의 `File.getCanonicalPath()`, Java NIO의 `Path.toRealPath()`, 그리고 IntelliJ/Gradle 가상 파일 시스템(VFS)은 의존성 인덱싱과 태스크 실행 전에 심볼릭 링크(Symbolic Link)와 디렉터리 정션(Directory Junction)을 **능동적으로 역참조**해 실제 물리 대상 경로(Canonical Path)를 복원합니다.
- **결과**:
  사용자 UI에는 `R:\.gradle`로 표시되더라도, KSP AA Worker 실행 시 해석되는 transformed jar의 물리 경로는 여전히 `C:\Users\<Username>\.gradle\...`입니다. 이를 `R:\Pixivanced-1\app`과 상대 경로 계산하면 내부적으로는 여전히 서로 다른 두 드라이브이므로 반드시 `this and base files have different roots` 예외가 발생합니다.

> ⚠️ **결론**: 「드라이브 간 소프트 링크」로 KSP를 속이려 하지 마세요. Gradle User Home은 반드시 프로젝트와 **같은 드라이브의 실제 물리 폴더**를 가리켜야 합니다.

---

## 6. 이후 유지 관리 권장 사항 및 디스크 공간 안내

1. **초기 빌드 소요 시간**:
   - Gradle User Home 경로를 변경한 후 첫 빌드 시에는 Gradle Wrapper, Android 빌드 플러그인 및 서드파티 의존성 라이브러리를 다시 다운로드하므로 네트워크 상태에 따라 시간이 걸리며 이는 정상입니다.
   - 기존 디렉터리에 있던 `gradle.properties`(예: `systemProp.https.proxyHost` 프록시, JVM 인자)와 `init.d/` 초기화 스크립트(예: 미러 저장소 설정)는 **자동으로 따라오지 않습니다**. 이전에 해당 설정에 의존해 의존성을 다운로드했다면 먼저 새 Gradle User Home으로 복사해야 하며, 그렇지 않으면 첫 빌드 시 의존성 다운로드 단계에서 멈출 수 있습니다.
2. **기존 캐시 정리**:
   - 마이그레이션 후 기존 `C:\Users\<Username>\.gradle\caches`의 캐시는 자동으로 삭제되지 않습니다. 새 환경에서 빌드가 정상 동작하는 것을 확인한 후, 기존 드라이브의 `.gradle/caches`를 수동으로 삭제해 소중한 시스템 드라이브 공간을 확보할 수 있습니다.
