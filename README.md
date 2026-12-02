# E3DAI

E3DAI는 AVEVA E3D 기술 자료를 검색하는 읽기 전용 MCP 서비스입니다. AI 도구에서 E3D 명령과 속성, PML·PML.NET, 모델링, 카탈로그, 도면에 관해 질문하면 적용 버전과 조건을 확인하는 데 필요한 기술 근거를 제공합니다.

## Windows 설치 및 사용

1. E3DAI 관리자에게 접속 토큰을 발급받습니다.
2. **[E3DAI-Setup.bat 다운로드](https://github.com/bittokki/E3DAI/releases/latest/download/E3DAI-Setup.bat)**를 눌러 파일을 저장하고 더블클릭합니다.
3. 저장된 토큰이 있으면 `1`로 기존 토큰을 사용하거나 `2`로 새 토큰을 입력합니다. `Enter the E3DAI token`이 나오면 발급받은 토큰 값만 붙여넣고 Enter를 누릅니다. `Bearer`는 붙이지 않습니다.
4. `[OK]`가 나온 AI 도구를 완전히 종료했다가 다시 엽니다. 예를 들어 “E3DAI로 E3D 3.1에서 PML `ARRAY.Sort()`가 원본 배열을 바꾸는지 확인해 줘”라고 질문합니다.

설치 파일은 Codex, Claude Code, GitHub Copilot(VS Code Agent 모드 및 CLI), Google Antigravity, Gemini CLI 중 설치가 감지된 도구만 설정합니다. 미설치 도구는 `[SKIP]`으로 표시합니다. `HTTP 401`이 나오면 발급받은 토큰을 확인하세요.

## 배치 없이 원격 MCP 연결

원격 MCP와 Bearer 인증을 지원하는 AI 도구의 MCP 설정에서 서버 이름을 `e3dai`, 전송 방식을 `Streamable HTTP`, 주소를 `https://e3dai.bittokki.com/mcp`로 설정합니다. 사용할 도구 이름은 `get_e3d_context`입니다.

Bearer 토큰 전용 입력란에는 발급받은 토큰 값만 입력합니다. 인증 헤더를 직접 추가하는 앱에서는 이름을 `Authorization`, 값을 `Bearer <발급받은 토큰>`으로 입력합니다. 아래 문구로 AI에 등록을 요청할 수도 있습니다.

> `https://e3dai.bittokki.com/mcp`를 `e3dai`라는 이름의 원격 MCP 서버로 등록해 줘. 사용할 도구는 `get_e3d_context`야. 발급받은 토큰은 내가 앱의 인증 설정에 직접 입력할게.

토큰은 AI 도구의 인증 설정에 직접 입력하고 채팅에 붙여넣지 마세요. 앱이 설정을 변경할 수 없으면 같은 주소를 MCP 설정 화면에서 등록하세요.
