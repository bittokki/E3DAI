import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { getConfig } from './config.mjs';
import { SearchEngine } from './search.mjs';
import { SecurityStore } from './security.mjs';

const MCP_SERVER_INSTRUCTIONS = [
  'E3DAI는 AVEVA E3D 전용 읽기 전용 기술 지식 근거 서버다.',
  '1. E3D 명령, PML1, PML2, PML.NET을 구분한다. get_e3d_context에 질문 요약(500자 이내), 핵심 심볼(최대 8개), 대상 버전, 아는 모듈과 필요한 검색어를 전달한다. 대상 버전이 없으면 3.1을 기준으로 조회한다. 대화 전문, 파일 내용, 경로, 비밀정보는 보내지 않는다.',
  '2. found는 검색 결과가 있다는 뜻이다. symbol_matches와 각 근거의 exact_symbols, partial_symbols를 확인한다. 근거 본문에서 구문과 인수, 반환값, 원본 객체 변경 여부, 실행 전제와 예외를 확인한다.',
  '3. applies_to와 version_match를 보고 대상 버전·모듈에 맞는 근거를 고른다. 동일한 구문과 동작이 대상 버전에서도 확인되면 이전 자료를 함께 쓴다. 이전 자료에만 있는 문법은 확인된 버전과 호환 여부를 밝힌다.',
  '4. 빠진 심볼이나 조건이 결론을 바꿀 때만 범위를 좁혀 한 번 더 조회한다. 근거가 부족하면 확인된 부분과 확인이 필요한 부분을 구분하고, 검증되지 않은 핵심 구문은 코드에 넣지 않는다. 연결 실패나 조회 한도를 알리고 retry_at 전에는 재시도하지 않는다.',
  '5. 필요한 설명, 코드, 예상 출력과 적용 버전·조건을 답한다. 실행 검증은 사용자가 묻거나 결론에 영향을 줄 때 설명하고, 실제 E3D 실행 기록이 있을 때만 실행했다고 답한다. 내부 문서 제목, evidence_id, release 또는 조회 내역을 기재하지 않는다. 출처나 참고 링크는 사용자가 요청했을 때만 확인 가능한 AVEVA 공식 문서로 제시한다.',
].join('\n');

function applySecurityHeaders(res) {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.setHeader('X-Content-Type-Options', 'nosniff');
}

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  applySecurityHeaders(res);
  for (const [k, v] of Object.entries(extraHeaders)) {
    res.setHeader(k, v);
  }
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

function validateHostAndOrigin(req, config) {
  const hostHeader = String(req.headers.host ?? '').trim().toLowerCase();
  if (!hostHeader || !config.allowedHosts.has(hostHeader)) {
    return { ok: false, reason: 'disallowed_host' };
  }

  const originHeader = req.headers.origin;
  if (originHeader !== undefined && String(originHeader).trim() !== '') {
    const normOrigin = String(originHeader).trim().toLowerCase();
    if (!config.allowedOrigins.has(normOrigin)) {
      return { ok: false, reason: 'disallowed_origin' };
    }
  }

  return { ok: true };
}

function readJsonBodyBounded(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    req.on('data', chunk => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        settled = true;
        const err = new Error('Payload Too Large');
        err.code = 'PAYLOAD_TOO_LARGE';
        reject(err);
        req.resume();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      if (total === 0) {
        resolve(undefined);
        return;
      }
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(JSON.parse(raw));
      } catch {
        const err = new Error('Invalid JSON');
        err.code = 'INVALID_JSON';
        reject(err);
      }
    });

    req.on('error', err => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function createPerRequestMcpServer({ searchEngine, security, deviceId }) {
  const mcp = new McpServer(
    {
      name: 'e3dai',
      version: '1.0.0',
    },
    {
      instructions: MCP_SERVER_INSTRUCTIONS,
    }
  );

  mcp.registerTool(
    'get_e3d_context',
    {
      title: 'AVEVA E3D 기술 지식 근거 조회',
      description:
        'AVEVA E3D 명령어, PML/PML.NET 구문, 카탈로그와 사양, 모델링, 도면 및 공학 기준에 관한 기술 근거를 조회한다.',
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      inputSchema: {
        question_summary: z
          .string()
          .min(1)
          .max(500)
          .describe('확인하려는 AVEVA E3D 기술 질문 핵심 요약 (최대 500자, 대화 전문이나 비밀 제외)'),
        e3d_version: z
          .string()
          .max(40)
          .optional()
          .describe('대상 AVEVA E3D 버전 (예: "3.1", 미상이면 생략 또는 "unknown")'),
        module: z
          .string()
          .max(60)
          .optional()
          .describe('대상 E3D 모듈 또는 영역 (예: "MODEL", "PARAGON", "DRAW", "ISODRAFT", "ADMIN", "PML", "PMLNET", 미상이면 생략)'),
        symbols: z
          .array(z.string().min(1).max(120))
          .max(8)
          .optional()
          .describe('정확한 PML 함수/폼/메서드/속성/명령어/오류코드 목록 (최대 8개, 예: ["PML REHASH ALL", "OBST", "(61,123)"])'),
        keywords: z
          .array(z.string().min(1).max(80))
          .max(8)
          .optional()
          .describe('보조 기술 검색 키워드 목록 (최대 8개)'),
      },
    },
    async args => {
      const quota = security.checkAndConsumeKnowledgeQuota(deviceId);
      if (!quota.allowed) {
        const payload = {
          status: 'quota_exceeded',
          release: searchEngine.getIndexStatus().release,
          evidence: [],
          limitations: [
            `조회 한도(${quota.scope}: 최대 ${quota.limit}회)를 초과했습니다. 재시도 가능 시각: ${quota.retryAt} (${quota.retryAfterSec}초 후).`,
          ],
          retry_after_sec: quota.retryAfterSec,
          retry_at: quota.retryAt,
          next_step: '지정된 재시도 가능 시점 이후에 꼭 필요한 핵심 질문만 다시 조회하세요.',
        };
        return {
          content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
        };
      }

      const result = searchEngine.queryContext(args);
      return {
        content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      };
    }
  );

  return mcp;
}

export async function startE3dAiServer(overrides = {}) {
  const config = getConfig(overrides);
  fs.mkdirSync(config.dataDir, { recursive: true });

  const security = new SecurityStore({
    stateDbPath: config.stateDbPath,
    ratePerMinuteDevice: config.ratePerMinuteDevice,
    quotaDailyTotal: config.quotaDailyTotal,
    quotaMonthlyTotal: config.quotaMonthlyTotal,
  });

  const searchEngine = new SearchEngine(config);
  let activeRequests = 0;

  const httpServer = http.createServer(async (req, res) => {
    applySecurityHeaders(res);

    const hostCheck = validateHostAndOrigin(req, config);
    if (!hostCheck.ok) {
      security.recordHttpRequest('unauthenticated');
      security.recordError(`403_${hostCheck.reason}`);
      sendJson(res, 403, { error: 'forbidden', reason: 'Host or Origin policy rejected the request.' });
      return;
    }

    const urlObj = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    const pathname = urlObj.pathname;

    // Minimal internal health endpoint (loopback inspection only, no sensitive metadata)
    if (pathname === '/healthz') {
      if (req.method !== 'GET') {
        sendJson(res, 405, { error: 'method_not_allowed' }, { Allow: 'GET' });
        return;
      }
      const idx = searchEngine.getIndexStatus();
      sendJson(res, idx.ready ? 200 : 503, {
        ok: idx.ready,
        service: 'e3dai-mcp',
        status: idx.ready ? 'ready' : 'index_unavailable',
      });
      return;
    }

    // Block all other paths strictly
    if (pathname !== '/mcp') {
      security.recordHttpRequest('unauthenticated');
      sendJson(res, 404, { error: 'not_found' });
      return;
    }

    // Enforce Bearer Token authentication BEFORE any MCP initialization, tool listing, or body parsing
    const auth = security.authenticateBearer(req.headers.authorization);
    if (!auth.ok) {
      security.recordHttpRequest('unauthenticated');
      security.recordError(`401_${auth.reason}`);
      sendJson(
        res,
        401,
        {
          jsonrpc: '2.0',
          error: { code: -32001, message: 'Unauthorized: valid Bearer token required.' },
          id: null,
        },
        { 'WWW-Authenticate': 'Bearer realm="e3dai-mcp"' }
      );
      return;
    }

    security.recordHttpRequest(auth.deviceId);

    if (req.method !== 'POST') {
      // Stateless MCP Streamable HTTP rejects standalone SSE GET / session DELETE cleanly
      sendJson(
        res,
        405,
        {
          jsonrpc: '2.0',
          error: { code: -32000, message: 'Method not allowed in stateless Streamable HTTP mode.' },
          id: null,
        },
        { Allow: 'POST' }
      );
      return;
    }

    if (activeRequests >= config.maxConcurrent) {
      security.recordError('429_concurrency_limit');
      sendJson(
        res,
        429,
        {
          jsonrpc: '2.0',
          error: { code: -32002, message: 'Server busy: concurrent request limit reached. Retry shortly.' },
          id: null,
        },
        { 'Retry-After': '2' }
      );
      return;
    }

    activeRequests += 1;
    let mcp = null;
    let transport = null;

    const cleanup = () => {
      if (transport) {
        const t = transport;
        transport = null;
        Promise.resolve(t.close()).catch(() => {});
      }
      if (mcp) {
        const m = mcp;
        mcp = null;
        Promise.resolve(m.close()).catch(() => {});
      }
    };

    res.on('close', cleanup);

    try {
      let parsedBody;
      try {
        parsedBody = await readJsonBodyBounded(req, config.maxBodyBytes);
      } catch (bodyErr) {
        if (bodyErr.code === 'PAYLOAD_TOO_LARGE') {
          security.recordError('413_payload_too_large');
          sendJson(res, 413, {
            jsonrpc: '2.0',
            error: { code: -32600, message: 'Request payload exceeds maximum allowed size.' },
            id: null,
          });
          return;
        }
        security.recordError('400_invalid_json');
        sendJson(res, 400, {
          jsonrpc: '2.0',
          error: { code: -32700, message: 'Parse error: invalid JSON body.' },
          id: null,
        });
        return;
      }

      mcp = createPerRequestMcpServer({
        searchEngine,
        security,
        deviceId: auth.deviceId,
      });

      transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
        enableJsonResponse: true,
      });

      await mcp.connect(transport);
      await transport.handleRequest(req, res, parsedBody);
    } catch {
      security.recordError('500_internal_error');
      if (!res.headersSent) {
        sendJson(res, 500, {
          jsonrpc: '2.0',
          error: { code: -32603, message: 'Internal server error.' },
          id: null,
        });
      } else {
        res.end();
      }
    } finally {
      activeRequests = Math.max(0, activeRequests - 1);
      cleanup();
    }
  });

  await new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(config.port, config.host, () => {
      httpServer.removeListener('error', reject);
      resolve();
    });
  });

  const addr = httpServer.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : config.port;
  config.allowedHosts.add(`127.0.0.1:${actualPort}`);
  config.allowedHosts.add(`localhost:${actualPort}`);
  config.allowedHosts.add(`[::1]:${actualPort}`);

  if (!overrides.skipPidFile) {
    fs.writeFileSync(config.pidFilePath, String(process.pid), 'utf8');
  }

  const closeServer = async () => {
    if (typeof httpServer.closeAllConnections === 'function') {
      httpServer.closeAllConnections();
    }
    await new Promise(resolve => httpServer.close(() => resolve()));
    security.close();
    if (!overrides.skipPidFile && fs.existsSync(config.pidFilePath)) {
      try {
        const pidContent = fs.readFileSync(config.pidFilePath, 'utf8').trim();
        if (pidContent === String(process.pid)) {
          fs.unlinkSync(config.pidFilePath);
        }
      } catch {}
    }
  };

  return {
    httpServer,
    host: config.host,
    port: actualPort,
    security,
    searchEngine,
    close: closeServer,
  };
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();

if (isMain) {
  startE3dAiServer()
    .then(srv => {
      console.log(`[e3dai] MCP Streamable HTTP server listening on http://${srv.host}:${srv.port}/mcp`);
      const shutdown = async () => {
        console.log('[e3dai] Shutting down...');
        await srv.close();
        process.exit(0);
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch(err => {
      console.error(`[e3dai] Failed to start server: ${err.message}`);
      process.exit(1);
    });
}
