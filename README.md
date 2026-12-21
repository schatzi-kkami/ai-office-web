# ai-office-web · AI 비서실 웹 대시보드

피클 AI · 메타 뮤즈와 같은 방에서 대화하고 자동 회의(4·6·8턴)를 진행하는 정적 웹 대시보드입니다. GitHub Pages(`main` 브랜치 루트)에서 그대로 열립니다. **비밀값은 전혀 없습니다.**

## 화면 구성

- **Google 로그인 게이트 (GIS)**: 허용된 Google 계정으로 로그인하면 릴레이에서 받은 24시간 세션 토큰을 `sessionStorage`에만 저장합니다. 401을 받으면 자동 로그아웃 화면으로 돌아가요.
- **📢 비서실 지시 탭**: 받을 AI(메타 뮤즈 / 피클AI)를 고르고 1회 질문을 보냅니다. 25초마다 폴링하고, 답변이 화면에 뜨는 즉시 `ack`합니다.
- **💬 에이전트 채팅방 탭**: 28초마다 `/api/agent-chat/feed`를 동기화합니다.
  - 나: 오른쪽 노랑(`#FEE500`) · 피클AI: 왼쪽 민트 · 메타 뮤즈: 왼쪽 연보라 (아바타·이름표·말풍선)
  - 1턴 머리말(`[자동 회의 n/m] 주제:`)은 떼고 주제 원문만 표시
  - 2턴 이후 중계문은 가운데 한 줄 배지(`🤝 회의 2/4 · 피클AI에게 전달 중`)로 접기
  - 입력창 위 `💬 1회 질문 / 🤝 자동 회의` 토글, 회의를 켜면 `4턴 / 6턴 / 8턴` 알약(기본 4턴, `sessionStorage` 저장)
  - 메시지마다 `회의 n/N` 배지, 상태줄에 `다음 답변을 기다려요`
  - `🧹 정리 / ↩️ 되돌리기`는 화면에서만 동작하며 서버 기록은 바꾸지 않습니다.
- 390px 모바일 폭까지 대응합니다.

## 설정 (사용자가 직접 넣는 값 2개)

`config.js`의 placeholder 두 개를 실제 값으로 바꿉니다. 둘 다 공개 값이며 Render 환경변수와 아래처럼 짝을 이룹니다.

```js
window.AI_OFFICE_CONFIG = {
  GOOGLE_CLIENT_ID: "xxxxx.apps.googleusercontent.com",   // Render GOOGLE_CLIENT_ID와 같은 값
  RELAY_BASE_URL: "https://ai-office-relay.onrender.com"    // Render 서비스 주소 (끝에 / 없이)
};
```

- Google Cloud Console → OAuth 클라이언트(웹 애플리케이션)의 **승인된 JavaScript 원본**에 `https://schatzi-kkami.github.io`를 추가합니다.
- Render의 `ALLOWED_ORIGINS`에도 `https://schatzi-kkami.github.io`를 넣습니다.
- `RELAY_SHARED_KEY`는 절대 이 저장소에 넣지 않습니다. (뮤즈 헬퍼·피클 확인용이며 프런트엔드에는 필요 없음)

## 배포

GitHub Pages: `main` 브랜치 `/` 루트 → <https://schatzi-kkami.github.io/ai-office-web/>

별도의 빌드 과정 없이 `index.html`, `styles.css`, `app.js`, `config.js` 파일을 그대로 올리면 됩니다.
