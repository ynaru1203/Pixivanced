# Pixivanced 직접 연결(Direct Connect) 기술 설명

## Cronet이란? (쉬운 설명)

Cronet은 **Chrome 브라우저의 네트워크 엔진을 앱에서 사용할 수 있도록 별도로 분리한 라이브러리**입니다.

Chrome으로 웹 페이지를 열 때, Chrome 내부의 네트워크 코드가 요청 전송, HTTPS 처리, HTTP/2 및 HTTP/3 프로토콜 지원 등을 담당합니다. Google은 이 코드를 Cronet이라는 라이브러리로 패키징하여 모든 Android 앱에서 도입할 수 있도록 했습니다.

**왜 사용할까요?**

일반적인 Android 앱은 네트워크 요청을 보낼 때 OkHttp를 사용하며, 하위 계층으로 **TCP + TLS**를 탑니다. GFW는 2018년 Pixiv를 차단한 이후 핸드셰이크 패킷에 `*.pixiv.net` SNI가 포함된 TCP+TLS 트래픽에 대해 전 포트 RST 차단을 수행하고 있습니다. 기존 방식은 "SNI 제거"를 통해 이를 우회했으나, TCP 경로의 유지보수가 점점 취약해졌습니다.

Cronet은 UDP 위에서 동작하는 **QUIC/HTTP3**를 지원합니다. 다만 한 가지 명확히 해야 할 점이 있습니다. **GFW가 "UDP를 제어하지 못하는 것"은 아닙니다.** 연구에 따르면 GFW는 이미 gQUIC을 파싱하고 iQUIC Initial 패킷의 SNI를 복호화하여 특정 도메인에 대해 UDP 계층 차단을 수행할 수 있습니다([USENIX Security 2025](https://gfw.report/publications/usenixsecurity25/zh/) 참조). 우리가 QUIC을 통해 통신할 수 있는 이유는 **`pixiv.net`이 현재 QUIC SNI 블랙리스트에 올라와 있지 않기 때문**입니다.

즉, 이는 "GFW가 막을 수 없는 길"이 아니라 "GFW가 아직 차단하지 않은 길"입니다. `pixiv.net`이 QUIC 블랙리스트에 추가되면 이 경로 역시 막히게 됩니다.

```
기존 요청: APP → OkHttp → TCP → TLS(pixiv SNI 포함) → GFW TCP RST ❌
Cronet  : APP → Cronet → UDP → QUIC(pixiv는 아직 QUIC 블랙리스트에 없음) → Cloudflare ✅
```

그 대가로 앱 용량이 몇 MB 정도 커지지만(Chrome의 네트워크 엔진이 포함됨), 현재 시점에서 사용 가능한 직접 연결을 확보할 수 있습니다.

---

## 배경

몇 가지 흔한 오해를 먼저 바로잡겠습니다(이전 프로젝트의 초기 릴리스 노트에서 잘못 설명된 부분 포함):

- **Pixiv API가 Cloudflare 위에 올라간 것은 최근 일이 아닙니다**: `app-api.pixiv.net`, `oauth.secure.pixiv.net`은 최소 2025년 중반부터 Cloudflare CDN으로 호스팅되고 있습니다([dnshistory.org](https://dnshistory.org/dns-records/app-api.pixiv.net) 참조).
- **Pixiv 구 IP는 퇴역하지 않았습니다**: `www.pixiv.net`은 `210.140.*` 대역을 통해 여전히 접근 가능합니다.
- **GFW의 `*.pixiv.net` SNI 차단은 새로운 것이 아닙니다**: 2018년 Pixiv 차단 시작 시점부터 해당 SNI가 포함된 TLS ClientHello에 대해 전 포트 TCP RST를 수행해 왔습니다.
- **도메인 프론팅(SNI 조작)이 "무력화된" 이유는 SNI-RST 때문이 아닙니다**: 오히려 SNI 조작/도메인 프론팅은 본래 SNI 기반 차단에 대응하기 위한 수단이었습니다. Cloudflare에서 사용할 수 없게 된 진짜 이유는 Cloudflare 엣지가 SNI와 HTTP Host의 일치 여부를 검증하여 고전적인 domain fronting이 더 이상 동작하지 않기 때문입니다.

기존의 직접 연결 방식은 주로 두 가지 전제에 의존했습니다:

1. **No-SNI TLS**: 핸드셰이크 패킷에 `pixiv.net`이 나타나지 않도록 하여 SNI 기반 RST를 회피
2. **커스텀 DNS**: 오염된 시스템 DNS를 우회하여 도메인을 접근 가능한 IP로 해석

2026년 4월 전후로 이 방식은 API 측에서 뚜렷한 성능 저하 및 오류를 보이기 시작했습니다. 일부 계정에서 403이나 핸드셰이크 예외가 발생하기 시작한 반면, 이미지 로딩(`i.pximg.net`, 여전히 Pixiv 자체 인프라 사용)은 영향을 받지 않았습니다. 구체적인 원인이 Pixiv 자체 리스크 제어인지, Cloudflare 규칙 변경인지, 혹은 다른 트리거인지 완전히 규명되지는 않았습니다. TCP+TLS 경로를 한 단계씩 계속 추적하는 대신, 우리는 직접 경로를 변경하여 **API 요청 전체를 HTTP/3로 이전**했습니다.

## 우리의 방안: 듀얼 채널 아키텍처

Pixivanced는 **QUIC + No-SNI TLS 듀얼 채널** 전략을 채택하여 API 요청과 이미지 로딩을 각각 처리합니다:

```
┌─────────────────────────────────────────────────┐
│                   Pixivanced                     │
│                                                  │
│  ┌──────────────┐       ┌──────────────────┐    │
│  │  API 요청     │       │   이미지 로딩     │    │
│  │  Retrofit     │       │    Glide          │    │
│  └──────┬───────┘       └────────┬─────────┘    │
│         │                        │               │
│  ┌──────▼───────┐       ┌────────▼─────────┐    │
│  │   Cronet      │       │   OkHttp          │    │
│  │   (QUIC/h3)   │       │   (No-SNI TLS)    │    │
│  │   UDP:443     │       │   TCP:443          │    │
│  └──────┬───────┘       └────────┬─────────┘    │
│         │                        │               │
└─────────┼────────────────────────┼───────────────┘
          │                        │
    ┌─────▼─────┐           ┌──────▼──────┐
    │ Cloudflare │           │ Pixiv 이미지 │
    │ CDN (API)  │           │ 서버         │
    │ 104.18.*   │           │ 210.140.*    │
    └───────────┘           └─────────────┘
```

### 채널 1: API 요청 — Cronet QUIC

**문제**: 방화벽이 TCP 계층에서 RST 패킷을 주입해 연결을 차단하므로 기존 HTTPS로는 서버에 도달할 수 없습니다.

**해법**: Chromium 네트워크 스택(Cronet)을 사용하여 HTTP/3 요청을 보냅니다. HTTP/3는 UDP 위에서 동작하는 QUIC 프로토콜을 기반으로 합니다. 방화벽의 TCP RST 메커니즘은 UDP 트래픽에 작동하지 않습니다.

구현 핵심:
- **Cronet 엔진**: Chromium의 `cronet-embedded` 라이브러리를 내장하고 QUIC을 활성화하며, 프로토콜 탐색 가속을 위해 QUIC Hint를 설정합니다.
- **DNS 우회**: `ExperimentalCronetEngine`의 `HostResolverRules`를 통해 Pixiv 도메인을 Cloudflare IP로 직접 매핑하여 오염된 시스템 DNS를 우회합니다.
- **OkHttp 브리지**: 커스텀 `CronetInterceptor`가 OkHttp의 `Interceptor` 인터페이스를 구현하여 기존 API 계층 코드 수정 없이 Retrofit 요청을 투명하게 Cronet으로 전달해 실행합니다.

```
요청 흐름:
Retrofit → OkHttp → CronetInterceptor → Cronet Engine → QUIC/UDP → Cloudflare
```

### 채널 2: 이미지 로딩 — No-SNI TLS

**문제**: 이미지 서버(`i.pximg.net`)는 여전히 Pixiv 기존 인프라 위에 있으며 QUIC을 지원하지 않습니다.

**해법**: 이미지 서버는 IP 기반으로 요청을 라우팅하며 TLS 핸드셰이크에 SNI 확장을 요구하지 않습니다. SNI를 제거하면 방화벽이 TLS ClientHello에서 대상 도메인을 식별할 수 없어 RST가 발생하지 않습니다.

구현 핵심:
- **RubySSLSocketFactory**: 커스텀 SSLSocketFactory로, TLS 소켓 생성 시 호스트명으로 `null`을 전달하여 Java TLS가 ClientHello에 SNI 확장을 포함하지 않도록 합니다.
- **HttpDns**: 커스텀 DNS 리졸버로, `i.pximg.net`을 사용 가능한 것으로 알려진 이미지 서버 IP로 매핑합니다(DoH 동적 해석 또는 하드코딩된 fallback 사용).
- **HTTP/1.1 강제**: HTTP/2 프로토콜 협상을 비활성화하여 여러 이미지 요청이 동일 연결을 재사용하지 않도록 합니다. 단일 연결이 방해를 받더라도 다른 이미지 로딩에 영향을 주지 않습니다.

```
요청 흐름:
Glide → OkHttp → RubySSLSocketFactory(No-SNI) → HttpDns(커스텀 IP) → TLS/TCP → Pixiv 이미지 서버
```

## 다른 방안을 사용하지 않는 이유

| 방안 | 문제점 |
|------|------|
| 순수 DoH + 커스텀 DNS | DNS는 우회할 수 있지만, TCP+TLS 핸드셰이크 패킷에 pixiv SNI가 남아 있으면 RST가 발생함 |
| TLS 핑거프린트 / Cipher Suite 변조 | 방화벽은 SNI 내용에 따라 차단하므로 TLS 핑거프린트와 무관함 |
| 도메인 프론팅 / SNI 조작 | Cloudflare 엣지가 SNI와 HTTP Host의 일치 여부를 검증하므로 고전적인 domain fronting을 Cloudflare에서 사용할 수 없음 |
| ECH(Encrypted ClientHello) | Pixiv의 Cloudflare 설정에서 ECH가 활성화되어 있지 않음 |
| 대체 포트(8443 등) | TCP 계층의 SNI 검사는 전 포트 대상이므로 포트를 바꿔도 소용없음 |
| 릴레이 / 프록시 서버 | 서드파티 서비스에 의존하므로 가용성을 제어할 수 없음 |

## 주요 의존성

- `org.chromium.net:cronet-embedded` — QUIC/HTTP3를 제공하는 Chromium 네트워크 스택
- `com.squareup.okhttp3:okhttp:4.12.0` — HTTP 클라이언트
- 커스텀 `CronetInterceptor` — OkHttp ↔ Cronet 브리지 계층
- 커스텀 `RubySSLSocketFactory` — No-SNI TLS 연결
- 커스텀 `HttpDns` — 오염 방지 DNS 해석, 도메인별 API/이미지 IP 분기
