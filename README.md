<div align="center">

<img src="public/icons/icon128.png" width="72" alt="아이콘" />

# 인천대 서비스 연동 도우미

PC 브라우저에서 INTIP, 유니돔, INU 에이전트 웹을 쓸 때<br />
인천대 포털·ERP·이러닝·도서관 정보를 **내 브라우저 세션으로** 조회하게 해 주는 Chrome 확장 프로그램입니다.

![Chrome MV3](https://img.shields.io/badge/Chrome_Extension-MV3-4285F4?style=flat-square&logo=googlechrome&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?style=flat-square&logo=typescript&logoColor=white)
![Vitest](https://img.shields.io/badge/Vitest-6E9F18?style=flat-square&logo=vitest&logoColor=white)

</div>

<br />

<table>
  <tr>
    <td align="center" width="50%"><img src="docs/images/popup-unlinked.png" width="300" alt="연동 전" /></td>
    <td align="center" width="50%"><img src="docs/images/popup-linked.png" width="300" alt="연동 후" /></td>
  </tr>
  <tr>
    <td align="center"><sub>연동 전: 포털 학번과 비밀번호 입력</sub></td>
    <td align="center"><sub>연동 후: 세션 만료까지 남은 시간, 연동 해제</sub></td>
  </tr>
</table>

## 왜 필요한가

모바일 앱에서는 숨은 웹뷰로 학생 기기에서 포털에 로그인해 학사 정보를 가져옵니다. PC 웹에는 그런 웹뷰가 없고, 서버가 대신 로그인하려면 학생 비밀번호를 서버에 맡겨야 합니다.

이 확장이 PC에서 앱의 숨은 웹뷰 역할을 합니다. 웹 페이지가 요청을 보내면 확장이 브라우저 안에서 포털에 로그인하고 결과만 돌려줍니다. 학번과 비밀번호는 브라우저 밖으로 나가지 않습니다.

## 동작 방식

```mermaid
sequenceDiagram
    participant W as 웹 (유니돔 · INTIP · INU 에이전트)
    participant C as content script
    participant B as background (service worker)
    participant P as 포털 · ERP · 도서관 · LMS
    W->>C: postMessage (같은 origin만 수락)
    C->>B: chrome.runtime.sendMessage
    B->>B: inu-action-core로 대상 주소·학번 검사
    B->>P: 포털 탭에서 로그인 후 ERP 요청
    P-->>B: SSV 응답
    B->>B: 필요한 학사 값만 추출 (개인정보 제외)
    B-->>C: 결과
    C-->>W: postMessage
```

- **실행기**: 요청 검증과 실행은 앱과 같이 쓰는 [`@inu-appcenter/inu-action-core`](https://github.com/inu-appcenter/inu-action-core)가 맡습니다. 확장은 Chrome 탭으로 포털을 여는 드라이버(`chromePortalDriver`)와 계정 저장소만 구현합니다.
- **계정 보관**: 학번과 비밀번호는 디스크에 쓰지 않는 `chrome.storage.session`에만 둡니다. 브라우저를 닫거나, 연동을 해제하거나, 60분 동안 쓰지 않으면 지웁니다. "세션 유지"를 끄면 한 번 쓰고 바로 버립니다. 비밀번호가 틀리면 저장된 계정을 지우고 웹에 연동 해제를 알립니다.
- **개인정보 제거**: ERP 응답(SSV)에는 이름, 주민번호, 연락처 같은 정보가 섞여 옵니다. 원본을 그대로 넘기지 않고, 브라우저 안에서 파싱해 입학 연도, 학과, 단과대, 학적 상태처럼 서비스에 필요한 값만 골라 웹으로 보냅니다.
- **연결 범위**: content script는 앱센터 서비스 도메인(`unidorm`, `intip`, `inu-agent`, `portal`.inuappcenter.kr)에서만 실행되고, 포털 요청은 `*.inu.ac.kr`로만 나갑니다.

## 설치

Chrome 웹 스토어 등록 전까지는 GitHub Releases의 ZIP으로 설치합니다.

1. [Releases](https://github.com/inu-appcenter/inu-campus-extension/releases)에서 최신 `inu-campus-extension-v*.zip`을 내려받아 압축을 풉니다. 이 폴더는 계속 쓰이므로 지우지 마세요.
2. 주소창에 `chrome://extensions`를 열고 오른쪽 위 **개발자 모드**를 켭니다.
3. **압축해제된 확장 프로그램을 로드합니다**를 누르고 압축을 푼 폴더(`manifest.json`이 있는 폴더)를 고릅니다.
4. 사용할 웹 페이지를 새로고침합니다.

업데이트할 때는 새 ZIP을 같은 폴더에 덮어쓰고 `chrome://extensions`에서 새로고침(↻)을 누릅니다.

## 사용

- 브라우저에서 이미 인천대 포털에 로그인해 있다면 그 세션을 그대로 씁니다.
- 아니면 웹의 계정 연동 화면이나 확장 팝업에서 포털 학번과 비밀번호를 입력합니다.
- 팝업에서 연동 상태와 남은 시간을 보고, 연동을 해제할 수 있습니다.

## 프로젝트 구조

```
src
├── background
│   ├── index.ts               # 메시지 처리: 계정 연동, 학사 조회, 에이전트 액션
│   ├── chromePortalDriver.ts  # Chrome 탭에서 포털 로그인과 ERP 요청 실행
│   ├── credentialStore.ts     # chrome.storage.session 계정 보관, 60분 미사용 만료
│   ├── ssvSanitizer.ts        # ERP 응답에서 필요한 학사 값만 추출
│   └── pageSnapshotScript.ts  # 학교 페이지 본문·링크 추출 (BROWSE 액션)
├── content/bridge.ts          # 웹 ↔ 확장 postMessage 중계
└── popup/popup.ts             # 연동 상태, 계정 입력, 연동 해제
public                         # manifest.json, popup.html, 아이콘
```

## 개발

```bash
npm install
npm run build          # dist/ 생성 (localhost 매칭, 소스맵 포함)
npm run typecheck
npm test
```

`dist` 폴더를 `chrome://extensions`에서 로드하면 로컬 웹(`localhost:5173`, `localhost:3000`)과 연결해 테스트할 수 있습니다.

### 배포

```bash
npm run package:store  # localhost와 소스맵을 뺀 release/inu-campus-extension-v<버전>.zip
```

버전 태그를 푸시하면 `.github/workflows/release.yml`이 같은 ZIP을 만들어 GitHub Release에 올립니다. 웹 스토어 등록 문구는 [`STORE_LISTING.md`](STORE_LISTING.md)에 있습니다.

## 관련 저장소

| 저장소 | 역할 |
|---|---|
| [inu-action-core](https://github.com/inu-appcenter/inu-action-core) | 요청 검증과 실행 공용 코어 |
| [unidorm-app](https://github.com/inu-appcenter/unidorm-app) | 같은 일을 모바일 숨은 웹뷰로 하는 앱 |

<br />

<div align="center">
  <sub>인천대학교 앱센터 · <a href="https://github.com/inu-appcenter">inu-appcenter</a></sub>
</div>
