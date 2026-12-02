import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function hashTokenSha256(token) {
  return crypto.createHash('sha256').update(String(token), 'utf8').digest('hex');
}

function timingSafeHexEqual(hexA, hexB) {
  if (typeof hexA !== 'string' || typeof hexB !== 'string') return false;
  if (hexA.length !== 64 || hexB.length !== 64) return false;
  const bufA = Buffer.from(hexA, 'hex');
  const bufB = Buffer.from(hexB, 'hex');
  if (bufA.length !== 32 || bufB.length !== 32) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function getUtcBuckets(nowMs = Date.now()) {
  const d = new Date(nowMs);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');

  const epochMinute = Math.floor(nowMs / 60_000);
  const nextMinuteMs = (epochMinute + 1) * 60_000;
  const nextDayMs = Date.UTC(yyyy, d.getUTCMonth(), d.getUTCDate() + 1, 0, 0, 0);
  const nextMonthMs = Date.UTC(yyyy, d.getUTCMonth() + 1, 1, 0, 0, 0);

  return {
    minuteKey: String(epochMinute),
    dayKey: `${yyyy}-${mm}-${dd}`,
    monthKey: `${yyyy}-${mm}`,
    nextMinuteMs,
    nextDayMs,
    nextMonthMs,
  };
}

export class SecurityStore {
  constructor({
    stateDbPath,
    ratePerMinuteDevice = 10,
    quotaDailyTotal = 200,
    quotaMonthlyTotal = 3000,
  }) {
    this.stateDbPath = stateDbPath;
    this.ratePerMinuteDevice = ratePerMinuteDevice;
    this.quotaDailyTotal = quotaMonthlyTotal < quotaDailyTotal ? quotaMonthlyTotal : quotaDailyTotal;
    this.quotaMonthlyTotal = quotaMonthlyTotal;

    fs.mkdirSync(path.dirname(stateDbPath), { recursive: true });
    this.db = new DatabaseSync(stateDbPath);
    this.#initSchema();
  }

  #initSchema() {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS api_tokens (
        device_id TEXT PRIMARY KEY,
        label TEXT NOT NULL DEFAULT '',
        token_sha256 TEXT UNIQUE NOT NULL,
        created_at TEXT NOT NULL,
        revoked_at TEXT,
        last_used_at TEXT,
        unlimited INTEGER NOT NULL DEFAULT 0 CHECK (unlimited IN (0, 1))
      );

      CREATE TABLE IF NOT EXISTS usage_counters (
        bucket_key TEXT PRIMARY KEY,
        count INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS error_counters (
        error_code TEXT PRIMARY KEY,
        count INTEGER NOT NULL DEFAULT 0,
        last_at TEXT NOT NULL
      );
    `);

    const hasUnlimitedColumn = () => this.db.prepare('PRAGMA table_info(api_tokens)')
      .all().some(column => column.name === 'unlimited');
    if (!hasUnlimitedColumn()) {
      this.db.exec('BEGIN IMMEDIATE TRANSACTION');
      try {
        if (!hasUnlimitedColumn()) {
          this.db.exec('ALTER TABLE api_tokens ADD COLUMN unlimited INTEGER NOT NULL DEFAULT 0 CHECK (unlimited IN (0, 1))');
        }
        this.db.exec('COMMIT');
      } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
      }
    }
  }

  close() {
    if (this.db) {
      try { this.db.close(); } catch {}
      this.db = null;
    }
  }

  issueToken(deviceId, label = '', { unlimited = false } = {}) {
    const cleanId = String(deviceId ?? '').trim();
    if (!/^[a-zA-Z0-9._-]{2,64}$/.test(cleanId)) {
      throw new Error('device_id must be 2-64 characters using [a-zA-Z0-9._-].');
    }
    const rawToken = `e3dai_${crypto.randomBytes(32).toString('hex')}`;
    const tokenHash = hashTokenSha256(rawToken);
    const nowIso = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO api_tokens (device_id, label, token_sha256, created_at, revoked_at, last_used_at, unlimited)
         VALUES (?, ?, ?, ?, NULL, NULL, ?)
         ON CONFLICT(device_id) DO UPDATE SET
           label = excluded.label,
           token_sha256 = excluded.token_sha256,
           created_at = excluded.created_at,
           revoked_at = NULL,
           unlimited = excluded.unlimited`
      )
      .run(cleanId, String(label ?? '').trim().slice(0, 120), tokenHash, nowIso, Number(unlimited));

    return {
      deviceId: cleanId,
      label: String(label ?? '').trim().slice(0, 120),
      token: rawToken,
      createdAt: nowIso,
      unlimited,
    };
  }

  revokeToken(deviceId) {
    const cleanId = String(deviceId ?? '').trim();
    const nowIso = new Date().toISOString();
    const res = this.db
      .prepare('UPDATE api_tokens SET revoked_at = ? WHERE device_id = ? AND revoked_at IS NULL')
      .run(nowIso, cleanId);
    return { deviceId: cleanId, revoked: Number(res.changes) > 0, revokedAt: nowIso };
  }

  listTokens() {
    return this.db
      .prepare(
        `SELECT device_id, label, created_at, revoked_at, last_used_at, unlimited
         FROM api_tokens
         ORDER BY created_at DESC`
      )
      .all()
      .map(r => ({
        device_id: r.device_id,
        label: r.label,
        active: r.revoked_at === null,
        created_at: r.created_at,
        revoked_at: r.revoked_at,
        last_used_at: r.last_used_at,
        unlimited: r.unlimited === 1,
      }));
  }

  authenticateBearer(authorizationHeader) {
    if (!authorizationHeader || typeof authorizationHeader !== 'string') {
      return { ok: false, reason: 'missing_authorization' };
    }
    const m = authorizationHeader.match(/^Bearer\s+([^\s]+)$/i);
    if (!m) {
      return { ok: false, reason: 'invalid_scheme' };
    }
    const presentedToken = m[1].trim();
    if (presentedToken.length < 32 || presentedToken.length > 256) {
      return { ok: false, reason: 'invalid_token_length' };
    }

    const candidateHash = hashTokenSha256(presentedToken);
    const activeRows = this.db
      .prepare('SELECT device_id, token_sha256, revoked_at FROM api_tokens')
      .all();

    let matchedRow = null;
    for (const row of activeRows) {
      if (timingSafeHexEqual(candidateHash, row.token_sha256)) {
        matchedRow = row;
      }
    }

    if (!matchedRow) {
      return { ok: false, reason: 'invalid_token' };
    }
    if (matchedRow.revoked_at !== null) {
      return { ok: false, reason: 'revoked_token' };
    }

    const nowIso = new Date().toISOString();
    this.db
      .prepare('UPDATE api_tokens SET last_used_at = ? WHERE device_id = ?')
      .run(nowIso, matchedRow.device_id);

    return { ok: true, deviceId: matchedRow.device_id };
  }

  recordHttpRequest(deviceId = 'unauthenticated', nowMs = Date.now()) {
    const { dayKey, monthKey } = getUtcBuckets(nowMs);
    const nowIso = new Date(nowMs).toISOString();
    const upsert = this.db.prepare(
      `INSERT INTO usage_counters (bucket_key, count, updated_at)
       VALUES (?, 1, ?)
       ON CONFLICT(bucket_key) DO UPDATE SET
         count = count + 1,
         updated_at = excluded.updated_at`
    );

    this.db.exec('BEGIN IMMEDIATE TRANSACTION');
    try {
      upsert.run(`http:day:${dayKey}`, nowIso);
      upsert.run(`http:month:${monthKey}`, nowIso);
      if (deviceId && deviceId !== 'unauthenticated') {
        upsert.run(`http:device:day:${deviceId}:${dayKey}`, nowIso);
      }
      this.db.exec('COMMIT');
    } catch (err) {
      try { this.db.exec('ROLLBACK'); } catch {}
      throw err;
    }
  }

  recordError(errorCode, nowMs = Date.now()) {
    const nowIso = new Date(nowMs).toISOString();
    this.db
      .prepare(
        `INSERT INTO error_counters (error_code, count, last_at)
         VALUES (?, 1, ?)
         ON CONFLICT(error_code) DO UPDATE SET
           count = count + 1,
           last_at = excluded.last_at`
      )
      .run(String(errorCode).slice(0, 64), nowIso);
  }

  /**
   * Atomically checks and consumes 1 knowledge query unit across device/minute, global/day, and global/month.
   * Never records question content, symbols, or responses.
   */
  checkAndConsumeKnowledgeQuota(deviceId, nowMs = Date.now()) {
    const { minuteKey, dayKey, monthKey, nextMinuteMs, nextDayMs, nextMonthMs } = getUtcBuckets(nowMs);
    const nowIso = new Date(nowMs).toISOString();

    const kMin = `query:min:${deviceId}:${minuteKey}`;
    const kDay = `query:day:${dayKey}`;
    const kMonth = `query:month:${monthKey}`;
    const kDevDay = `query:device:day:${deviceId}:${dayKey}`;

    const getCountStmt = this.db.prepare('SELECT count FROM usage_counters WHERE bucket_key = ?');
    const upsertStmt = this.db.prepare(
      `INSERT INTO usage_counters (bucket_key, count, updated_at)
       VALUES (?, 1, ?)
       ON CONFLICT(bucket_key) DO UPDATE SET
         count = count + 1,
         updated_at = excluded.updated_at`
    );

    this.db.exec('BEGIN IMMEDIATE TRANSACTION');
    try {
      const token = this.db.prepare('SELECT unlimited FROM api_tokens WHERE device_id = ?').get(deviceId);
      if (token?.unlimited === 1) {
        upsertStmt.run(`query:unlimited:day:${dayKey}`, nowIso);
        upsertStmt.run(`query:unlimited:month:${monthKey}`, nowIso);
        upsertStmt.run(kDevDay, nowIso);
        this.db.exec('COMMIT');
        return { allowed: true };
      }

      const curMin = Number(getCountStmt.get(kMin)?.count || 0);
      if (curMin >= this.ratePerMinuteDevice) {
        this.db.exec('COMMIT');
        this.recordError('quota_exceeded_device_minute', nowMs);
        return {
          allowed: false,
          scope: 'device_per_minute',
          limit: this.ratePerMinuteDevice,
          current: curMin,
          retryAfterSec: Math.max(1, Math.ceil((nextMinuteMs - nowMs) / 1000)),
          retryAt: new Date(nextMinuteMs).toISOString(),
        };
      }

      const curDay = Number(getCountStmt.get(kDay)?.count || 0);
      if (curDay >= this.quotaDailyTotal) {
        this.db.exec('COMMIT');
        this.recordError('quota_exceeded_daily_total', nowMs);
        return {
          allowed: false,
          scope: 'daily_total',
          limit: this.quotaDailyTotal,
          current: curDay,
          retryAfterSec: Math.max(1, Math.ceil((nextDayMs - nowMs) / 1000)),
          retryAt: new Date(nextDayMs).toISOString(),
        };
      }

      const curMonth = Number(getCountStmt.get(kMonth)?.count || 0);
      if (curMonth >= this.quotaMonthlyTotal) {
        this.db.exec('COMMIT');
        this.recordError('quota_exceeded_monthly_total', nowMs);
        return {
          allowed: false,
          scope: 'monthly_total',
          limit: this.quotaMonthlyTotal,
          current: curMonth,
          retryAfterSec: Math.max(1, Math.ceil((nextMonthMs - nowMs) / 1000)),
          retryAt: new Date(nextMonthMs).toISOString(),
        };
      }

      upsertStmt.run(kMin, nowIso);
      upsertStmt.run(kDay, nowIso);
      upsertStmt.run(kMonth, nowIso);
      upsertStmt.run(kDevDay, nowIso);

      // Opportunistically prune old minute buckets older than 2 hours
      const staleMinThreshold = `query:min:`;
      if (curMin === 0) {
        const cutoffMin = Number(minuteKey) - 120;
        const minRows = this.db
          .prepare("SELECT bucket_key FROM usage_counters WHERE bucket_key LIKE 'query:min:%'")
          .all();
        const delStmt = this.db.prepare('DELETE FROM usage_counters WHERE bucket_key = ?');
        for (const r of minRows) {
          const parts = String(r.bucket_key).split(':');
          const mNum = Number(parts[parts.length - 1]);
          if (Number.isFinite(mNum) && mNum < cutoffMin) {
            delStmt.run(r.bucket_key);
          }
        }
      }

      this.db.exec('COMMIT');
      return {
        allowed: true,
        remaining: {
          deviceMinute: this.ratePerMinuteDevice - (curMin + 1),
          dailyTotal: this.quotaDailyTotal - (curDay + 1),
          monthlyTotal: this.quotaMonthlyTotal - (curMonth + 1),
        },
      };
    } catch (err) {
      try { this.db.exec('ROLLBACK'); } catch {}
      throw err;
    }
  }

  getStats(nowMs = Date.now()) {
    const { dayKey, monthKey } = getUtcBuckets(nowMs);
    const getCount = key =>
      Number(this.db.prepare('SELECT count FROM usage_counters WHERE bucket_key = ?').get(key)?.count || 0);

    const deviceRows = this.db
      .prepare('SELECT bucket_key, count FROM usage_counters WHERE bucket_key LIKE ?')
      .all(`query:device:day:%:${dayKey}`);

    const errors = this.db
      .prepare('SELECT error_code, count, last_at FROM error_counters ORDER BY last_at DESC')
      .all();

    return {
      utc_day: dayKey,
      utc_month: monthKey,
      http_requests: {
        today: getCount(`http:day:${dayKey}`),
        this_month: getCount(`http:month:${monthKey}`),
      },
      knowledge_queries: {
        today: getCount(`query:day:${dayKey}`) + getCount(`query:unlimited:day:${dayKey}`),
        daily_limit: this.quotaDailyTotal,
        this_month: getCount(`query:month:${monthKey}`) + getCount(`query:unlimited:month:${monthKey}`),
        monthly_limit: this.quotaMonthlyTotal,
        by_device_today: Object.fromEntries(
          deviceRows.map(r => {
            const parts = String(r.bucket_key).split(':');
            return [parts[3], r.count];
          })
        ),
      },
      active_devices: this.listTokens().filter(t => t.active).length,
      error_counts: errors,
    };
  }

  backupTo(targetFilePath) {
    fs.mkdirSync(path.dirname(targetFilePath), { recursive: true });
    if (fs.existsSync(targetFilePath)) {
      fs.unlinkSync(targetFilePath);
    }
    const escaped = targetFilePath.replace(/'/g, "''");
    this.db.exec(`VACUUM INTO '${escaped}'`);
  }
}
