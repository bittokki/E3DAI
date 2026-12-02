import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { loadCorpusReadOnly, ALLOWED_DOMAINS } from './corpus-parser.mjs';

export function normalizeSymbolKey(str) {
  return String(str ?? '')
    .trim()
    .toLocaleLowerCase()
    .replace(/\s+/g, ' ');
}

export function stripLeadingPmlSigils(str) {
  return normalizeSymbolKey(str).replace(/^(?:!!|!|\$m\b|\$p\b|:)/i, '').trim();
}

/**
 * Builds a fresh SQLite FTS5 index, validates integrity and row counts,
 * and atomically swaps it into indexDbPath. On error, any existing indexDbPath remains untouched.
 */
export function buildCorpusIndex({ corpusDir, indexDbPath, onBeforeSwap }) {
  const { release, docCount, docs } = loadCorpusReadOnly(corpusDir);
  if (docCount === 0) {
    throw new Error('Corpus contains 0 documents; aborting index build to preserve existing index.');
  }

  const dir = path.dirname(indexDbPath);
  fs.mkdirSync(dir, { recursive: true });

  const tmpPath = `${indexDbPath}.tmp-${process.pid}-${Date.now()}`;
  let db = null;

  try {
    db = new DatabaseSync(tmpPath);
    db.exec(`
      PRAGMA journal_mode = DELETE;
      PRAGMA synchronous = FULL;

      CREATE TABLE meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE documents (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        domain TEXT NOT NULL,
        applies_to_status TEXT NOT NULL,
        applies_to_json TEXT NOT NULL,
        symbols_json TEXT NOT NULL,
        aliases_json TEXT NOT NULL,
        related_json TEXT NOT NULL,
        highlights_json TEXT NOT NULL,
        body TEXT NOT NULL,
        char_len INTEGER NOT NULL
      );

      CREATE TABLE symbol_lookup (
        norm_key TEXT NOT NULL,
        bare_key TEXT NOT NULL,
        raw_value TEXT NOT NULL,
        doc_id TEXT NOT NULL,
        kind TEXT NOT NULL
      );

      CREATE INDEX idx_symbol_norm ON symbol_lookup(norm_key);
      CREATE INDEX idx_symbol_bare ON symbol_lookup(bare_key);
      CREATE INDEX idx_docs_domain ON documents(domain);

      CREATE VIRTUAL TABLE documents_fts USING fts5(
        id UNINDEXED,
        title,
        symbols_text,
        aliases_text,
        domain,
        body,
        tokenize = "unicode61 tokenchars '_!$:.-()'"
      );
    `);

    const insertMeta = db.prepare('INSERT INTO meta (key, value) VALUES (?, ?)');
    const insertDoc = db.prepare(`
      INSERT INTO documents (
        id, title, domain, applies_to_status, applies_to_json,
        symbols_json, aliases_json, related_json, highlights_json, body, char_len
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const insertSym = db.prepare(`
      INSERT INTO symbol_lookup (norm_key, bare_key, raw_value, doc_id, kind)
      VALUES (?, ?, ?, ?, ?)
    `);
    const insertFts = db.prepare(`
      INSERT INTO documents_fts (id, title, symbols_text, aliases_text, domain, body)
      VALUES (?, ?, ?, ?, ?, ?)
    `);

    const byDomain = Object.fromEntries(ALLOWED_DOMAINS.map(d => [d, 0]));

    db.exec('BEGIN IMMEDIATE TRANSACTION');
    for (const doc of docs) {
      byDomain[doc.domain] = (byDomain[doc.domain] || 0) + 1;
      insertDoc.run(
        doc.id,
        doc.title,
        doc.domain,
        doc.applies_to_status,
        JSON.stringify(doc.applies_to),
        JSON.stringify(doc.symbols),
        JSON.stringify(doc.aliases),
        JSON.stringify(doc.related),
        JSON.stringify(doc.highlights),
        doc.body,
        doc.char_len
      );

      for (const sym of doc.symbols) {
        const nk = normalizeSymbolKey(sym);
        const bk = stripLeadingPmlSigils(sym);
        if (nk) insertSym.run(nk, bk || nk, sym, doc.id, 'symbol');
      }
      for (const al of doc.aliases) {
        const nk = normalizeSymbolKey(al);
        const bk = stripLeadingPmlSigils(al);
        if (nk) insertSym.run(nk, bk || nk, al, doc.id, 'alias');
      }

      insertFts.run(
        doc.id,
        doc.title,
        doc.symbols.join(' | '),
        doc.aliases.join(' | '),
        doc.domain,
        doc.body
      );
    }

    const builtAt = new Date().toISOString();
    insertMeta.run('release', release);
    insertMeta.run('doc_count', String(docCount));
    insertMeta.run('built_at', builtAt);
    insertMeta.run('by_domain', JSON.stringify(byDomain));
    db.exec('COMMIT');

    const checkRow = db.prepare('SELECT COUNT(*) AS cnt FROM documents').get();
    const integrity = db.prepare('PRAGMA integrity_check').get();
    if (Number(checkRow?.cnt) !== docCount || integrity?.integrity_check !== 'ok') {
      throw new Error('Generated SQLite index failed validation check.');
    }

    db.close();
    db = null;

    if (typeof onBeforeSwap === 'function') {
      onBeforeSwap();
    }

    // Windows may deny replacement while another process has the SQLite file open.
    // Retry the single rename so the current index stays available in the meantime.
    const retryDelay = new Int32Array(new SharedArrayBuffer(4));
    const retryUntil = Date.now() + 5000;
    for (;;) {
      try {
        fs.renameSync(tmpPath, indexDbPath);
        break;
      } catch (err) {
        const retryable = process.platform === 'win32' && ['EACCES', 'EBUSY', 'EPERM'].includes(err.code);
        if (!retryable || Date.now() >= retryUntil) throw err;
        Atomics.wait(retryDelay, 0, 0, 50);
      }
    }

    return {
      release,
      docCount,
      builtAt,
      byDomain,
    };
  } catch (err) {
    if (db) {
      try { db.close(); } catch {}
    }
    if (fs.existsSync(tmpPath)) {
      try { fs.unlinkSync(tmpPath); } catch {}
    }
    throw err;
  }
}
