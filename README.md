# E3DAI

E3DAI는 AVEVA E3D 기술 자료를 검색하는 읽기 전용 MCP 서비스입니다. AI 도구에서 E3D 명령과 속성, PML·PML.NET, 모델링, 카탈로그, 도면에 관해 질문하면 적용 버전과 조건을 확인하는 데 필요한 기술 근거를 제공합니다.

## Windows 설치 및 사용

1. E3DAI 관리자에게 접속 토큰을 발급받습니다.
2. **[E3DAI-Setup.bat 다운로드](https://github.com/bittokki/E3DAI/releases/latest/download/E3DAI-Setup.bat)**를 눌러 파일을 저장하고 더블클릭합니다.
3. `Enter the E3DAI token`이 나오면 발급받은 토큰 값만 붙여넣고 Enter를 누릅니다.
4. 원격 MCP 주소는 `https://e3dai.bittokki.com/mcp`이며 도구 이름은 `get_e3d_context`입니다.

배치 없이 연결하려면 AI한테 이렇게 요청하시면 됩니다.

> `https://e3dai.bittokki.com/mcp`를 `e3dai`라는 이름의 원격 MCP 서버로 등록해 줘. 사용할 도구는 `get_e3d_context`야.
