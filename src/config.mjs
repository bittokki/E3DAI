import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '..');

function loadDotEnvFile(envPath) {
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = line.slice(0, eqIdx).trim();
    let val = line.slice(eqIdx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = val;
    }
  }
}

loadDotEnvFile(path.join(REPO_ROOT, '.env'));

function parsePositiveInt(val, fallback, min = 1, max = 1_000_000) {
  if (val === undefined || val === '') return fallback;
  const n = Number.parseInt(String(val), 10);
  if (!Number.isFinite(n) || n < min || n > max) return fallback;
  return n;
}

function parseCsvLower(val) {
  if (!val) return [];
  return String(val)
    .split(',')
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);
}

export function getConfig(overrides = {}) {
  const host = (overrides.host ?? process.env.E3DAI_HOST ?? '127.0.0.1').trim();
  if (host !== '127.0.0.1' && host !== '::1' && host !== 'localhost') {
    throw new Error(
      `Security policy violation: E3DAI_HOST must bind to loopback only (127.0.0.1 or ::1). Refusing "${host}".`
    );
  }

  const port = parsePositiveInt(overrides.port ?? process.env.E3DAI_PORT, 8765, 0, 65535);

  const legacyCorpusKey = ['DR', 'DCI_CORPUS_DIR'].join('');
  const corpusOverride = overrides.corpusDir?.trim();
  const corpus = process.env.E3DAI_CORPUS_DIR?.trim()
    || process.env[legacyCorpusKey]?.trim()
    || path.join('local', 'corpus');
  const corpusDir = corpusOverride ? path.resolve(corpusOverride) : path.resolve(REPO_ROOT, corpus);

  const dataDir = path.resolve(overrides.dataDir ?? process.env.E3DAI_DATA_DIR ?? path.join(REPO_ROOT, 'data'));
  const backupsDir = path.resolve(
    overrides.backupsDir ?? process.env.E3DAI_BACKUPS_DIR ?? path.join(REPO_ROOT, 'backups')
  );

  const indexDbPath = path.join(dataDir, 'index.sqlite');
  const stateDbPath = path.join(dataDir, 'state.sqlite');
  const pidFilePath = path.join(dataDir, 'server.pid');

  const configuredHosts = parseCsvLower(overrides.allowedHosts ?? process.env.E3DAI_ALLOWED_HOSTS);
  const allowedHosts = new Set([
    '127.0.0.1',
    `127.0.0.1:${port}`,
    'localhost',
    `localhost:${port}`,
    '[::1]',
    `[::1]:${port}`,
    ...configuredHosts,
    ...configuredHosts.filter(h => !h.includes(':')).map(h => `${h}:${port}`),
  ]);

  const allowedOrigins = new Set(parseCsvLower(overrides.allowedOrigins ?? process.env.E3DAI_ALLOWED_ORIGINS));

  return {
    repoRoot: REPO_ROOT,
    host,
    port,
    corpusDir,
    dataDir,
    backupsDir,
    indexDbPath,
    stateDbPath,
    pidFilePath,
    allowedHosts,
    allowedOrigins,
    ratePerMinuteDevice: parsePositiveInt(process.env.E3DAI_RATE_PER_MINUTE_DEVICE, 10, 1, 600),
    quotaDailyTotal: parsePositiveInt(process.env.E3DAI_QUOTA_DAILY_TOTAL, 200, 1, 100000),
    quotaMonthlyTotal: parsePositiveInt(process.env.E3DAI_QUOTA_MONTHLY_TOTAL, 3000, 1, 1000000),
    maxEvidenceCount: parsePositiveInt(process.env.E3DAI_MAX_EVIDENCE_COUNT, 5, 1, 10),
    maxResponseChars: parsePositiveInt(process.env.E3DAI_MAX_RESPONSE_CHARS, 12000, 1000, 50000),
    maxConcurrent: parsePositiveInt(process.env.E3DAI_MAX_CONCURRENT, 4, 1, 32),
    maxBodyBytes: parsePositiveInt(process.env.E3DAI_MAX_BODY_BYTES, 16384, 1024, 131072),
  };
}
