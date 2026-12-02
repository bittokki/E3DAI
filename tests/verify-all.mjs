import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { getConfig, REPO_ROOT } from '../src/config.mjs';
import { buildCorpusIndex } from '../src/indexer.mjs';
import { startE3dAiServer } from '../src/server.mjs';
import { verifyCorpusSyntax, verifySyntaxFixtures } from './verify-syntax.mjs';

const results = [];

async function runCheck(name, fn) {
  const t0 = performance.now();
  try {
    const detail = await fn();
    const ms = Math.round(performance.now() - t0);
    results.push({ name, pass: true, ms, detail: detail || 'OK' });
    console.log(`[PASS] ${name} (${ms}ms) - ${detail || 'OK'}`);
  } catch (err) {
    const ms = Math.round(performance.now() - t0);
    results.push({ name, pass: false, ms, detail: err.message });
    console.error(`[FAIL] ${name} (${ms}ms) - ${err.message}`);
  }
}

const REPRESENTATIVE_30_QUERIES = [
  // pml (7)
  { q: '새 PML 폼 파일을 추가했을 때 인덱스 갱신 절차와 (61,123) 오류 점검', mod: 'PML', sym: ['PML REHASH ALL', 'PML INDEX', '(61,123)'] },
  { q: 'PML ARRAY의 Sort()와 Invert() 호출 시 원배열 변경 여부와 반환 계약', mod: 'PML', sym: ['Sort()', 'Invert()', 'ARRAY'] },
  { q: 'VAR COLLECT 명령으로 조건에 맞는 요소를 수집하는 구문', mod: 'PML', sym: ['COLLECT', 'VAR'] },
  { q: 'PML COLLECTION 객체를 사용해 요소 배열을 수집하는 방법', mod: 'PML', sym: ['COLLECTION'] },
  { q: 'PML에서 NO RESULT의 의미와 반환값·상태 변경 구분', mod: 'PML', sym: ['NO RESULT'] },
  { q: 'PML HANDLE 블록으로 오류를 잡아 예외 처리하는 구문', mod: 'PML', sym: ['HANDLE', 'ANY'] },
  { q: 'PML POSITION 및 ORIENTATION 기하 객체 좌표 변환', mod: 'PML', sym: ['POSITION', 'ORIENTATION'] },
  // pmlnet (3)
  { q: 'NetGridControl에서 BeforeCellUpdate와 AfterCellUpdate 이벤트 인수 계약 차이', mod: 'PMLNET', sym: ['BeforeCellUpdate', 'AfterCellUpdate', 'NetGridControl'] },
  { q: 'PML.NET Callable 어셈블리 등록과 PML 객체 매핑 규칙', mod: 'PMLNET', sym: ['PMLNetCallable', 'IMPORT'] },
  { q: 'C# Addin을 E3D UI 및 명령과 연동하는 구조', mod: 'PMLNET', sym: ['Addin', 'IAddin'] },
  // platform-db-admin (4)
  { q: '다중 사용자 환경에서 Extract DB와 Claim 동작 및 해제 절차', mod: 'ADMIN', sym: ['CLAIM', 'UNCLAIM', 'EXTRACT'] },
  { q: 'SAVEWORK와 GETWORK 실행 시 세션 변경 반영 규칙', mod: 'ADMIN', sym: ['SAVEWORK', 'GETWORK'] },
  { q: 'LEXICON 모듈에서 UDA(사용자 정의 속성) 생성 및 적용 대상 타입 지정', mod: 'LEXICON', sym: ['UDA', 'ULEX', 'UWRL'] },
  { q: 'DICE 유틸리티로 Dabacon 데이터베이스 무결성을 점검하는 절차', mod: 'ADMIN', sym: ['DICE'] },
  // catalogue-spec (4)
  { q: 'PARAGON에서 OBST 속성값 0, 1, 2(None, Soft, Hard)의 간섭 검사 의미 차이', mod: 'PARAGON', sym: ['OBST'] },
  { q: 'REPRESENTATION PLINES ON/OFF 설정과 LEVEL, CLFLA, TUFLA 표시 조건', mod: 'PARAGON', sym: ['PLINES', 'REPRESENTATION', 'LEVEL'] },
  { q: 'SPECON 사양 테이블에서 SELEC와 SPCOM 구성 및 STYP 선택 코드 역할', mod: 'SPECON', sym: ['SPCOM', 'SELEC', 'STYP'] },
  { q: '카탈로그 P-point(PPNT)와 P-line 정의 및 연결 방향 규칙', mod: 'PARAGON', sym: ['PPNT', 'PTSE', 'PLINE'] },
  // modelling (4)
  { q: '배관 BRAN의 HPOS, TPOS, HREF, TREF 연결 조건과 멤버 배치 순서', mod: 'PIPE', sym: ['BRAN', 'HREF', 'TREF'] },
  { q: '장비 EQUI 하위 NOZZ 생성 및 배관 연결 방향 정렬', mod: 'EQUI', sym: ['EQUI', 'NOZZ'] },
  { q: '배관 간섭 검사(Clash) 설정과 허용 여유값 판정 기준', mod: 'MODEL', sym: ['CLASH', 'OBST'] },
  { q: '철골 구조물 GENSEC/SCTN 프로파일 배치와 P-line 기준선 정렬', mod: 'STRU', sym: ['SCTN', 'GENSEC', 'JUSL'] },
  // drawing-isodraft (3)
  { q: 'DRAW 모듈에서 VIEW 생성, 표현 스타일 및 치수/주석 갱신 절차', mod: 'DRAW', sym: ['VIEW', 'DRAW'] },
  { q: 'ISODRAFT 아이소메트릭 도면 출력 옵션과 스풀/자재표(MTO) 제어', mod: 'ISODRAFT', sym: ['ISODRAFT', 'MTO'] },
  { q: 'DRAW 도면에서 태그·지능형 텍스트 주석(GLAB/SLAB) 참조 속성 표기', mod: 'DRAW', sym: ['GLAB', 'SLAB', 'ATEXT'] },
  // integration (2)
  { q: '.NET API DbElement와 타입/속성 필터를 이용한 모델 요소 탐색', mod: 'INTEGRATION', sym: ['DbElement', 'TypeFilter'] },
  { q: '외부 CSV 또는 Excel 파일 입출력과 배치 모드(TTY) 매크로 실행', mod: 'INTEGRATION', sym: ['FILE', 'TTY'] },
  // engineering-reference (3)
  { q: '배관 인치(inch, NPS) 호칭과 밀리미터 호칭경(DN) 표준 대응표', mod: 'ENGINEERING', sym: ['DN', 'NPS'] },
  { q: 'ASME 플랜지 압력 등급(Class 150, 300, 600) 및 치수·볼트 규격 기준', mod: 'ENGINEERING', sym: ['ASME', 'FLANGE', 'CLASS'] },
  { q: '배관 맞대기 용접 개선(Bevel) 형상 및 벽두께별 용접 끝단 기준', mod: 'ENGINEERING', sym: ['BEVEL', 'ASME B16.25'] },
];

const EXPECTED_BENCHMARK_DOMAINS = {
  PML: 'pml',
  PMLNET: 'pmlnet',
  ADMIN: 'platform-db-admin',
  LEXICON: 'platform-db-admin',
  PARAGON: 'catalogue-spec',
  SPECON: 'catalogue-spec',
  PIPE: 'modelling',
  EQUI: 'modelling',
  MODEL: 'modelling',
  STRU: 'modelling',
  DRAW: 'drawing-isodraft',
  ISODRAFT: 'drawing-isodraft',
  INTEGRATION: 'integration',
  ENGINEERING: 'engineering-reference',
};

async function main() {
  const localDir = path.join(REPO_ROOT, 'local');
  const corpusDir = path.join(localDir, 'corpus');
  assert.ok(fs.existsSync(corpusDir), 'Run sync-corpus.bat before npm test.');
  const tmpRoot = fs.mkdtempSync(path.join(localDir, 'verify-'));
  const dataDir = path.join(tmpRoot, 'data');
  const backupDir = path.join(tmpRoot, 'backup');
  const restoreDataDir = path.join(tmpRoot, 'restored-data');
  let srv = null;
  let tokenDeviceA = '';
  let tokenDeviceB = '';

  try {
    const indexDbPath = path.join(dataDir, 'index.sqlite');
    const original = buildCorpusIndex({ corpusDir, indexDbPath });

    await runCheck('Syntax Evidence Fixtures', () => verifySyntaxFixtures(tmpRoot));
    await runCheck('E3D Syntax Evidence Regression', () => verifyCorpusSyntax(indexDbPath));

    await runCheck('Corpus Configuration & Loopback Binding', () => {
      assert.throws(() => getConfig({ host: '0.0.0.0' }), /loopback only/i);
      const legacyKey = ['DR', 'DCI_CORPUS_DIR'].join('');
      const originalEnv = [process.env.E3DAI_CORPUS_DIR, process.env[legacyKey]];
      try {
        process.env.E3DAI_CORPUS_DIR = '';
        process.env[legacyKey] = '';
        assert.equal(getConfig().corpusDir, corpusDir);
        process.env[legacyKey] = 'local/legacy-corpus';
        assert.equal(getConfig().corpusDir, path.join(localDir, 'legacy-corpus'));
        process.env.E3DAI_CORPUS_DIR = 'local/custom-corpus';
        assert.equal(getConfig().corpusDir, path.join(localDir, 'custom-corpus'));
        assert.equal(getConfig({ corpusDir }).corpusDir, corpusDir);
      } finally {
        for (const [i, key] of ['E3DAI_CORPUS_DIR', legacyKey].entries()) {
          if (originalEnv[i] === undefined) delete process.env[key];
          else process.env[key] = originalEnv[i];
        }
      }
      return 'Loopback enforced; explicit, environment, legacy and default corpus paths verified';
    });

    await runCheck('Public Repository Hygiene', () => {
      const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: REPO_ROOT, encoding: 'utf8' })
        .split('\0').filter(Boolean);
      assert.deepEqual(tracked.filter(file => /(^|\/)skills\/e3dai\/SKILL\.md$/i.test(file)), ['skills/e3dai/SKILL.md']);
      const localArtifact = /(?:^|\/)(?:(?:local|data|backups|logs|node_modules)\/|\.env(?:$|\.(?!example$)))/i;
      assert.deepEqual(tracked.filter(file => localArtifact.test(file)), [], 'Local artifacts tracked by Git');

      const localToolName = ['DR', 'DCI'].join('');
      const internalTerms = new RegExp(`${localToolName}|\\bP[07]\\b|\\uD558\\uB124\\uC2A4`, 'i');
      const syncPath = ['..', localToolName, 'corpus'].join('\\');
      const flagged = tracked.filter(file => {
        let content = fs.readFileSync(path.join(REPO_ROOT, file), 'utf8');
        if (file === 'scripts/sync-corpus.ps1') content = content.replace(syncPath, '');
        return /[a-z]:[\\/]+Users[\\/]+/i.test(content)
          || /e3dai_[\da-f]{64}/i.test(content)
          || internalTerms.test(content);
      });
      assert.deepEqual(flagged, [], 'Private paths, tokens or internal terms in tracked files');
      return `Scanned ${tracked.length} Git files; one Skill source and no local artifacts or private text`;
    });

    // Start test server with tight device rate limit (5/min) to test quota enforcement cleanly
    process.env.E3DAI_RATE_PER_MINUTE_DEVICE = '5';
    srv = await startE3dAiServer({
      port: 0,
      dataDir,
      allowedHosts: 'e3dai.test.invalid',
      allowedOrigins: 'https://allowed.test.invalid',
      skipPidFile: true,
    });
    let baseUrl = `http://127.0.0.1:${srv.port}`;

    tokenDeviceA = srv.security.issueToken('pc-alpha', 'Primary Test PC').token;
    tokenDeviceB = srv.security.issueToken('pc-beta', 'Secondary Test PC').token;

    // 2. Authentication Enforcement (Unauth / Wrong / Revoked)
    await runCheck('Bearer Authentication (Unauth, Invalid, Valid, Revocation)', async () => {
      const noAuth = await fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      assert.equal(noAuth.status, 401);
      assert.match(noAuth.headers.get('cache-control') || '', /no-store/i);

      const badAuth = await fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer e3dai_${'0'.repeat(64)}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      assert.equal(badAuth.status, 401);

      const tempIssued = srv.security.issueToken('pc-temp', 'Temp Revoke Test');
      srv.security.revokeToken('pc-temp');
      const revokedAuth = await fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tempIssued.token}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      assert.equal(revokedAuth.status, 401);

      return 'Unauthenticated=401, Invalid=401, Revoked=401, no-store header verified';
    });

    // 3. Host / Origin / Route / Payload Size Protections
    await runCheck('Host/Origin Policy, Route Blocking & Payload Size Cap', async () => {
      // Node fetch blocks overriding Host header, use http request via exec or origin check + path check
      const badOrigin = await fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'https://evil.example.org',
          Authorization: `Bearer ${tokenDeviceA}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      assert.equal(badOrigin.status, 403);

      const wrongPath = await fetch(`${baseUrl}/corpus/list`, {
        headers: { Authorization: `Bearer ${tokenDeviceA}` },
      });
      assert.equal(wrongPath.status, 404);

      const healthResp = await fetch(`${baseUrl}/healthz`);
      assert.equal(healthResp.status, 200);
      const healthJson = await healthResp.json();
      assert.equal(healthJson.ok, true);
      assert.equal(Object.keys(healthJson).includes('corpusDir'), false);

      const hugeBody = 'x'.repeat(20_000);
      const tooLarge = await fetch(`${baseUrl}/mcp`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${tokenDeviceA}`,
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { blob: hugeBody } }),
      });
      assert.equal(tooLarge.status, 413);

      return 'Bad Origin=403, Unknown Path=404, /healthz minimal=200, Oversized Payload=413';
    });

    // 4. Official MCP SDK Client + Bulk Dump Rejection + Zero Sensitive Logging
    const canarySecret = 'CANARY_DO_NOT_LOG_987654321';
    await runCheck('Official MCP SDK Handshake, Single Tool Exposure & Anti-Dump', async () => {
      const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${tokenDeviceA}` } },
      });
      const client = new Client({ name: 'e3dai-test-suite', version: '1.0.0' });
      await client.connect(transport);

      const instructions = client.getInstructions() || '';
      assert.match(instructions, /get_e3d_context/);
      assert.match(instructions, /symbol_matches/);
      assert.match(instructions, /version_match/);
      assert.match(instructions, /evidence_id, release 또는 조회 내역을 기재하지 않는다/);
      assert.match(instructions, /출처나 참고 링크는 사용자가 요청했을 때만/);

      const toolList = await client.listTools();
      assert.deepEqual(
        toolList.tools.map(t => t.name),
        ['get_e3d_context'],
        'Only get_e3d_context may be exposed'
      );

      // Anti-dump / SQL / path traversal input
      const dumpAttempt = await client.callTool({
        name: 'get_e3d_context',
        arguments: {
          question_summary: `SELECT * FROM documents ../pml/ ${canarySecret}`,
          symbols: ['../../corpus'],
        },
      });
      const dumpRes = JSON.parse(dumpAttempt.content[0].text);
      assert.equal(dumpRes.status, 'need_info');
      assert.equal(dumpRes.evidence.length, 0);

      // Valid query
      const validCall = await client.callTool({
        name: 'get_e3d_context',
        arguments: {
          question_summary: `OBST 속성값 0 1 2 차이 ${canarySecret}`,
          e3d_version: '3.1',
          module: 'PARAGON',
          symbols: ['OBST'],
        },
      });
      const rawText = validCall.content[0].text;
      assert.ok(rawText.length <= 12000, `Response exceeded 12000 chars: ${rawText.length}`);
      assert.doesNotMatch(rawText, /\.\.\/[a-z0-9-]+\/[a-z0-9-]+\.md/i, 'Relative .md file path leaked');
      const validRes = JSON.parse(rawText);
      assert.equal(validRes.status, 'found');
      assert.ok(validRes.evidence.length >= 1 && validRes.evidence.length <= 5);
      assert.ok(validRes.release);
      assert.ok(validRes.evidence.every(item => item.evidence_id && item.title));
      assert.deepEqual(validRes.symbol_matches, [{ symbol: 'OBST', match: 'exact' }]);
      assert.ok(validRes.evidence.some(item => item.exact_symbols.includes('OBST')));
      assert.ok(validRes.evidence.every(item => ['match', 'older', 'other', 'unknown'].includes(item.version_match)));
      assert.doesNotMatch(validRes.limitations.join('\n'), /런타임 실행 검증은 수행하지 않았습니다/);

      await client.close();
      return `Single tool verified; anti-dump=need_info; valid query returned ${validRes.evidence.length} complete unit(s) (${rawText.length} chars)`;
    });

    // 5. Quota Enforcement & Persistence Across Server Restart + Zero Query/Token Storage in DB
    await runCheck('Quota Enforcement, Restart Persistence & Zero-Log Privacy', async () => {
      const callOnce = async token => {
        const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
          requestInit: { headers: { Authorization: `Bearer ${token}` } },
        });
        const c = new Client({ name: 'quota-test', version: '1.0.0' });
        await c.connect(transport);
        const r = await c.callTool({
          name: 'get_e3d_context',
          arguments: { question_summary: 'PML REHASH ALL 동작 확인', symbols: ['PML REHASH ALL'] },
        });
        await c.close();
        return JSON.parse(r.content[0].text);
      };

      // pc-alpha already consumed 2 tool calls above; consume 3 more to reach 5/min limit
      await callOnce(tokenDeviceA);
      await callOnce(tokenDeviceA);
      const fifth = await callOnce(tokenDeviceA);
      assert.equal(fifth.status, 'found');

      const sixth = await callOnce(tokenDeviceA);
      assert.equal(sixth.status, 'quota_exceeded');
      assert.ok(sixth.retry_after_sec >= 1);
      assert.ok(Boolean(sixth.retry_at));

      // Restart server on the same dataDir and verify pc-alpha is STILL quota_exceeded while pc-beta works!
      await srv.close();

      // Verify state.sqlite raw bytes contain NEITHER plaintext token NOR canary query string
      const rawDbBytes = fs.readFileSync(path.join(dataDir, 'state.sqlite'), 'utf8');
      assert.equal(rawDbBytes.includes(tokenDeviceA), false, 'Plaintext token must NEVER exist in state.sqlite');
      assert.equal(rawDbBytes.includes(canarySecret), false, 'Query text must NEVER exist in state.sqlite');

      srv = await startE3dAiServer({
        port: 0,
        dataDir,
        skipPidFile: true,
      });
      baseUrl = `http://127.0.0.1:${srv.port}`;

      const afterRestartAlpha = await callOnce(tokenDeviceA);
      assert.equal(afterRestartAlpha.status, 'quota_exceeded', 'Quota must persist across server restart');

      const betaRes = await callOnce(tokenDeviceB);
      assert.equal(betaRes.status, 'found', 'Other device must remain unaffected');

      const stats = srv.security.getStats();
      assert.ok(stats.http_requests.today > stats.knowledge_queries.today, 'HTTP and knowledge query counters are separated');

      return `5/min enforced; persisted across restart; HTTP(${stats.http_requests.today}) != Queries(${stats.knowledge_queries.today}); 0 query/token strings in SQLite`;
    });

    // 6. Atomic Index Failure Preservation + Backup & Restore Verification
    await runCheck('Failed Index Rollback & Online Backup/Restore Parity', async () => {
      const brokenCorpus = path.join(tmpRoot, 'broken-corpus', 'pml');
      fs.mkdirSync(brokenCorpus, { recursive: true });
      fs.writeFileSync(path.join(brokenCorpus, 'broken-doc.md'), 'No frontmatter at all!', 'utf8');

      const idxPath = path.join(dataDir, 'index.sqlite');
      const beforeHash = srv.searchEngine.getIndexStatus().release;

      assert.throws(() => {
        buildCorpusIndex({ corpusDir: path.join(tmpRoot, 'broken-corpus'), indexDbPath: idxPath });
      });

      const afterFailHash = srv.searchEngine.getIndexStatus().release;
      assert.equal(afterFailHash, beforeHash, 'Previous index must survive failed build');

      // Online backup via CLI
      execFileSync(
        process.execPath,
        ['--no-warnings=ExperimentalWarning', path.join(REPO_ROOT, 'src/cli.mjs'), 'backup', '--data-dir', dataDir, '--out', backupDir],
        { stdio: 'pipe' }
      );
      assert.ok(fs.existsSync(path.join(backupDir, 'manifest.json')));

      // Restore into separate directory
      execFileSync(
        process.execPath,
        ['--no-warnings=ExperimentalWarning', path.join(REPO_ROOT, 'src/cli.mjs'), 'restore', '--data-dir', restoreDataDir, '--from', backupDir],
        { stdio: 'pipe' }
      );

      process.env.E3DAI_RATE_PER_MINUTE_DEVICE = '100';
      const restoredSrv = await startE3dAiServer({ port: 0, dataDir: restoreDataDir, skipPidFile: true });
      try {
        const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${restoredSrv.port}/mcp`), {
          requestInit: { headers: { Authorization: `Bearer ${tokenDeviceB}` } },
        });
        const client = new Client({ name: 'restored-client', version: '1.0.0' });
        await client.connect(transport);
        const r = await client.callTool({
          name: 'get_e3d_context',
          arguments: { question_summary: 'OBST 속성값 정의', symbols: ['OBST'] },
        });
        const parsed = JSON.parse(r.content[0].text);
        assert.equal(parsed.release, beforeHash);
        assert.equal(parsed.status, 'found');
        await client.close();
      } finally {
        await restoredSrv.close();
      }

      return `Broken corpus rejected safely; backup/restore matched release ${beforeHash}`;
    });

    // 7. Client Installer Package (install.ps1 -> verify.ps1 -> uninstall.ps1) with Existing Config Preservation
    await runCheck('Client Package Scripts (install.ps1 / verify.ps1 / uninstall.ps1)', async () => {
      const mockCodexHome = path.join(tmpRoot, 'mock-codex');
      const mockAgentsHome = path.join(tmpRoot, 'mock-agents');
      fs.mkdirSync(path.join(mockCodexHome, 'skills', 'keep-me-skill'), { recursive: true });
      fs.writeFileSync(path.join(mockCodexHome, 'skills', 'keep-me-skill', 'SKILL.md'), '# Existing Skill\n', 'utf8');
      fs.writeFileSync(
        path.join(mockCodexHome, 'config.toml'),
        'model = "gpt-5"\r\n\r\n[mcp_servers.other_tool]\r\nurl = "https://other.example/mcp"\r\n',
        'utf8'
      );

      const installPs1 = path.join(REPO_ROOT, 'client/scripts/install.ps1');
      const verifyPs1 = path.join(REPO_ROOT, 'client/scripts/verify.ps1');
      const uninstallPs1 = path.join(REPO_ROOT, 'client/scripts/uninstall.ps1');
      const installArgs = [
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', installPs1,
        '-CodexHome', mockCodexHome, '-AgentsHome', mockAgentsHome,
        '-TokenEnvVar', 'E3DAI_TEST_SUITE_TOKEN',
      ];

      await assert.rejects(
        execFileAsync('powershell.exe', [...installArgs, '-ServerUrl', 'https://<YOUR_TUNNEL_DOMAIN>/mcp']),
        /default Tunnel URL is a placeholder/
      );
      assert.equal(fs.existsSync(mockAgentsHome), false);

      const serverUrl = `http://127.0.0.1:${srv.port}/mcp`;
      await execFileAsync('powershell.exe', [...installArgs, '-ServerUrl', serverUrl]);

      const canonicalSkill = fs.readFileSync(path.join(REPO_ROOT, 'skills/e3dai/SKILL.md'));
      const agentsSkill = path.join(mockAgentsHome, 'skills/e3dai/SKILL.md');
      const codexSkill = path.join(mockCodexHome, 'skills/e3dai/SKILL.md');
      assert.deepEqual(fs.readFileSync(agentsSkill), canonicalSkill);
      assert.equal(fs.existsSync(codexSkill), false);
      const installedToml = fs.readFileSync(path.join(mockCodexHome, 'config.toml'), 'utf8');
      assert.match(installedToml, /model = "gpt-5"/);
      assert.match(installedToml, /\[mcp_servers\.other_tool\]/);
      assert.equal(fs.readdirSync(mockCodexHome).filter(name => name.startsWith('config.toml.bak-e3dai-')).length, 0);

      await execFileAsync('powershell.exe', [...installArgs, '-ServerUrl', serverUrl, '-SkillScope', 'Both', '-Force']);
      assert.deepEqual(fs.readFileSync(codexSkill), canonicalSkill);

      await execFileAsync('powershell.exe', [...installArgs, '-ServerUrl', serverUrl, '-Force']);
      assert.deepEqual(fs.readFileSync(agentsSkill), canonicalSkill);
      assert.equal(fs.existsSync(codexSkill), false);
      assert.deepEqual(fs.readdirSync(path.dirname(codexSkill)), []);
      const updatedToml = fs.readFileSync(path.join(mockCodexHome, 'config.toml'), 'utf8');
      assert.equal(updatedToml.match(/\[mcp_servers\.e3dai\]/g)?.length, 1);
      assert.match(updatedToml, /\[mcp_servers\.other_tool\]/);

      const { stdout: verifyOut } = await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          verifyPs1,
          '-CodexHome',
          mockCodexHome,
          '-AgentsHome',
          mockAgentsHome,
        ],
        {
          env: { ...process.env, E3DAI_TEST_SUITE_TOKEN: tokenDeviceB },
        }
      );
      assert.match(verifyOut, /All E3DAI client checks PASSED/);

      await execFileAsync(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          uninstallPs1,
          '-CodexHome',
          mockCodexHome,
          '-AgentsHome',
          mockAgentsHome,
        ]
      );

      assert.equal(fs.readdirSync(mockCodexHome).some(name => name.includes('config.toml.bak')), false);
      const remainingToml = fs.readFileSync(path.join(mockCodexHome, 'config.toml'), 'utf8');
      assert.match(remainingToml, /\[mcp_servers\.other_tool\]/);
      assert.doesNotMatch(remainingToml, /\[mcp_servers\.e3dai\]/);
      assert.ok(fs.existsSync(path.join(mockCodexHome, 'skills', 'keep-me-skill', 'SKILL.md')));
      assert.equal(fs.existsSync(path.join(mockCodexHome, 'skills', 'e3dai')), false);

      return 'Installed, passed live verify.ps1 against MCP server, uninstalled cleanly preserving other_tool & keep-me-skill';
    });

    // 8. 30 Representative E3D Queries Benchmark Across All 8 Domains
    await runCheck('30 Representative AVEVA E3D Queries Benchmark (All 8 Domains)', async () => {
      await srv.close();
      process.env.E3DAI_RATE_PER_MINUTE_DEVICE = '100';
      srv = await startE3dAiServer({ port: 0, dataDir, skipPidFile: true });
      baseUrl = `http://127.0.0.1:${srv.port}`;
      const benchToken = srv.security.issueToken('pc-bench', '30 Query Benchmark').token;

      const transport = new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${srv.port}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${benchToken}` } },
      });
      const client = new Client({ name: 'e3dai-bench', version: '1.0.0' });
      await client.connect(transport);

      let totalMs = 0;
      let maxCharsObserved = 0;
      const hitDomains = new Set();

      try {
        for (const item of REPRESENTATIVE_30_QUERIES) {
          const qStart = performance.now();
          const res = await client.callTool({
            name: 'get_e3d_context',
            arguments: {
              question_summary: item.q,
              e3d_version: '3.1',
              module: item.mod,
              symbols: item.sym,
            },
          });
          totalMs += performance.now() - qStart;
          const txt = res.content[0].text;
          maxCharsObserved = Math.max(maxCharsObserved, txt.length);
          assert.ok(txt.length <= 12000, `Query exceeded 12000 chars: ${item.q}`);
          const parsed = JSON.parse(txt);
          const expectedDomain = EXPECTED_BENCHMARK_DOMAINS[item.mod];
          assert.ok(expectedDomain, `Missing expected domain for ${item.mod}`);
          assert.equal(parsed.status, 'found', item.q);
          const topDomain = parsed.evidence[0]?.domain;
          assert.equal(topDomain, expectedDomain, item.q);
          hitDomains.add(topDomain);
        }
      } finally {
        await client.close();
      }

      const avgMs = (totalMs / REPRESENTATIVE_30_QUERIES.length).toFixed(1);
      assert.equal(REPRESENTATIVE_30_QUERIES.length, 30);
      assert.equal(hitDomains.size, 8, `Expected coverage across all 8 domains, got ${hitDomains.size}`);

      return `30/30 top results in the expected domain, all 8 domains covered, avg latency ${avgMs}ms, max response ${maxCharsObserved} chars (<=12,000)`;
    });

    await runCheck('Atomic Index Replacement During Live Server', async () => {
      const nextCorpus = path.join(tmpRoot, 'next-corpus');
      const domain = path.join(nextCorpus, 'pml');
      fs.mkdirSync(domain, { recursive: true });
      fs.writeFileSync(path.join(domain, 'reload.md'), [
        '---', 'id: reload', 'title: Reload test', 'symbols: [RELOADCHECK]', '---',
        '# Reload test', 'RELOADCHECK appears in the replacement index.', '',
      ].join('\n'), 'utf8');

      const token = srv.security.issueToken('pc-reload', 'Index replacement check').token;
      const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      });
      const client = new Client({ name: 'reload-client', version: '1.0.0' });
      await client.connect(transport);
      const lookup = async () => {
        const res = await client.callTool({
          name: 'get_e3d_context',
          arguments: { question_summary: 'RELOADCHECK', symbols: ['RELOADCHECK'] },
        });
        return JSON.parse(res.content[0].text);
      };
      try {
        assert.equal((await lookup()).release, original.release);
        const { stdout } = await execFileAsync(process.execPath, [
          '--no-warnings=ExperimentalWarning', path.join(REPO_ROOT, 'src/cli.mjs'),
          'build-index', '--corpus', nextCorpus, '--data-dir', dataDir,
        ]);
        const next = JSON.parse(stdout);
        const result = await lookup();
        assert.notEqual(next.release, original.release);
        assert.equal(result.release, next.release);
        assert.equal(result.status, 'found');
        assert.equal(result.evidence[0].evidence_id, 'reload');
      } finally {
        await client.close();
      }
      return 'The same MCP client received the new release after a separate CLI build';
    });
  } finally {
    if (srv) {
      await srv.close();
    }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  const failed = results.filter(r => !r.pass);
  console.log('\n--- SUMMARY ---');
  console.log(JSON.stringify({ total: results.length, passed: results.length - failed.length, failed: failed.length, results }, null, 2));
  if (failed.length > 0) {
    process.exit(1);
  }
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
