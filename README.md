# E3DAI

E3DAI는 AVEVA E3D 기술 자료를 검색하는 읽기 전용 MCP 서비스입니다. AI 도구에서 E3D 명령과 속성, PML·PML.NET, 모델링, 카탈로그, 도면에 관해 질문하면 적용 버전과 조건을 확인하는 데 필요한 기술 근거를 제공합니다.

## Windows 설치 및 사용

1. E3DAI 관리자에게 접속 토큰을 발급받습니다.
2. **[E3DAI-Setup.bat 다운로드](https://github.com/bittokki/E3DAI/releases/latest/download/E3DAI-Setup.bat)**를 눌러 파일을 저장하고 더블클릭합니다.
3. `Enter the E3DAI token`이 나오면 발급받은 토큰 값만 붙여넣고 Enter를 누릅니다. `Bearer`는 붙이지 않습니다. 입력한 토큰은 화면에 그대로 표시되지 않습니다.
4. `E3DAI is configured`가 나오면 사용 중인 AI 도구를 완전히 종료했다가 다시 엽니다. 예를 들어 “E3DAI로 E3D 3.1에서 PML `ARRAY.Sort()`가 원본 배열을 바꾸는지 확인해 줘”라고 질문합니다.

설치 파일은 Codex, Claude Code, GitHub Copilot(VS Code Agent 모드 및 CLI), Google Antigravity, Gemini CLI에 E3DAI 접속을 설정합니다. `HTTP 401`이 나오면 발급받은 토큰을 확인하세요.
