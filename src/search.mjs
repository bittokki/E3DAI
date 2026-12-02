import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { normalizeSymbolKey, stripLeadingPmlSigils } from './indexer.mjs';

const MODULE_DOMAIN_BOOST_MAP = {
  model: ['modelling', 'catalogue-spec'],
  design: ['modelling', 'catalogue-spec'],
  pipe: ['modelling', 'catalogue-spec', 'engineering-reference'],
  piping: ['modelling', 'catalogue-spec', 'engineering-reference'],
  equi: ['modelling'],
  equipment: ['modelling'],
  stru: ['modelling', 'engineering-reference'],
  structure: ['modelling', 'engineering-reference'],
  hvac: ['modelling'],
  cable: ['modelling'],
  hangers: ['modelling'],
  supports: ['modelling'],
  paragon: ['catalogue-spec', 'engineering-reference'],
  specon: ['catalogue-spec', 'engineering-reference'],
  cata: ['catalogue-spec'],
  catalogue: ['catalogue-spec'],
  spec: ['catalogue-spec', 'engineering-reference'],
  draw: ['drawing-isodraft'],
  draft: ['drawing-isodraft'],
  isodraft: ['drawing-isodraft'],
  iso: ['drawing-isodraft'],
  admin: ['platform-db-admin'],
  lexicon: ['platform-db-admin'],
  monitor: ['platform-db-admin'],
  dice: ['platform-db-admin'],
  dabacon: ['platform-db-admin', 'integration'],
  pml: ['pml', 'pmlnet'],
  pml1: ['pml'],
  pml2: ['pml'],
  pmlnet: ['pmlnet', 'integration'],
  dotnet: ['pmlnet', 'integration'],
  csharp: ['pmlnet', 'integration'],
  integration: ['integration'],
  engineering: ['engineering-reference'],
};

const SUSPICIOUS_BULK_OR_INJECTION_RE =
  /(?:\.\.[/\\]|[a-zA-Z]:\\|\/etc\/|\bSELECT\s+\*\s+FROM\b|\bDROP\s+TABLE\b|\bUNION\s+SELECT\b|(?:전체|모든)\s*(?:문서|목록|정본|덤프|다운로드)|dump\s+all|list\s+all\s+doc)/i;

function extractSpecialTokens(text) {
  const out = new Set();
  const str = String(text ?? '');

  // Error codes like (61,123) or (2,109)
  for (const m of str.matchAll(/\(\s*\d+\s*,\s*\d+\s*\)/g)) {
    out.add(m[0].replace(/\s+/g, ''));
  }
  // PML forms/variables/macros/methods like !!form, !arr.sort(), $M, $P, :UDA
  for (const m of str.matchAll(/(?:!!|!|\$[A-Za-z]|:)[A-Za-z0-9_.]+(?:\(\))?/g)) {
    out.add(m[0]);
  }
  // General technical tokens (preserving _ . : -)
  for (const m of str.matchAll(/[\p{L}\p{N}_!$:.-]{2,}/gu)) {
    const tok = m[0].replace(/^[.-]+|[.-]+$/g, '');
    if (tok.length >= 2) out.add(tok);
  }
  return [...out];
}

function escapeFtsToken(tok) {
  return `"${String(tok).replace(/"/g, '""')}"`;
}

function symbolPattern(key) {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^a-z0-9_!$:])${escaped}(?![a-z0-9_!$])`, 'i');
}

function getVersionParts(value) {
  return /\b\d+(?:\.\d+)+\b/.exec(value)?.[0].split('.').map(Number);
}

function classifyVersion(appliesTo, requested) {
  if (!requested) return 'unknown';
  let older = false;
  let other = false;

  for (const { product, releases } of appliesTo) {
    if (/\bPDMS\b/i.test(product) && !/\b(?:E3D|Everything3D)\b/i.test(product)) {
      older = true;
      continue;
    }
    if (!/\b(?:E3D|Everything3D)\b/i.test(product) && !/^\d+(?:\.\d+)+$/.test(product.trim())) continue;

    for (const value of [product, ...releases]) {
      const version = getVersionParts(value);
      if (!version) continue;
      // A major/minor release covers its patches. Keep two explicitly different patches distinct.
      const firstDifference = version.slice(0, requested.length).findIndex((n, i) => n !== requested[i]);
      if (firstDifference === -1) return 'match';
      if (version[firstDifference] < requested[firstDifference]) older = true;
      else other = true;
    }
  }

  if (older) return 'older';
  return other ? 'other' : 'unknown';
}

const VERSION_RANK = { match: 3, older: 2, unknown: 1, other: 0 };

function parseMarkdown(body) {
  const blocks = [];
  let heading = '';
  let lines = [];
  let fence;

  const flush = (code = false) => {
    if (!lines.length) return;
    blocks.push({ heading, text: lines.join('\n'), code });
    lines = [];
  };

  for (const line of body.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      lines.push(line);
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) {
        flush(true);
        fence = undefined;
      }
    } else if (marker) {
      flush();
      fence = marker[1];
      lines.push(line);
    } else if (/^#{1,6}\s/.test(line)) {
      flush();
      heading = line.trim();
    } else if (!line.trim()) {
      flush();
    } else {
      lines.push(line);
    }
  }
  if (!fence) flush();
  return { blocks, complete: !fence };
}

function renderBlocks(blocks) {
  let lastHeading;
  const parts = [];
  for (const { heading, text } of blocks) {
    if (heading && heading !== lastHeading) parts.push(heading);
    parts.push(text);
    lastHeading = heading;
  }
  return parts.join('\n\n');
}

function excerptBlocks(blocks, matchers) {
  return blocks.map((block, index) => {
    const text = normalizeSymbolKey(block.text);
    const matches = matchers.filter(({ pattern }) => pattern.test(text)).length;
    const condition = /적용|전제|조건|주의|예외|계약|conditions?|prerequisites?|returns?/i.test(block.heading);
    const example = /구문|예제|syntax|example/i.test(block.heading);
    const priority = block.code
      ? (matches ? 90 : 40) + (example ? 10 : 0)
      : (condition ? 50 : 10) + (matches ? 18 : 0);
    return { index, priority: priority + matches };
  }).sort((a, b) => b.priority - a.priority || a.index - b.index);
}

export class SearchEngine {
  constructor({ indexDbPath, maxEvidenceCount = 5, maxResponseChars = 12000 }) {
    this.indexDbPath = indexDbPath;
    this.maxEvidenceCount = maxEvidenceCount;
    this.maxResponseChars = maxResponseChars;
  }

  #withIndex(read) {
    if (!fs.existsSync(this.indexDbPath)) return read(null);
    // Keep one snapshot per operation and release the Windows file handle afterward.
    const db = new DatabaseSync(this.indexDbPath, { readOnly: true });
    try {
      return read(db);
    } finally {
      db.close();
    }
  }

  getIndexStatus() {
    return this.#withIndex(db => this.#readIndexStatus(db));
  }

  #readIndexStatus(db) {
    if (!db) {
      return { ready: false, release: 'unavailable', docCount: 0 };
    }
    const rows = db.prepare('SELECT key, value FROM meta').all();
    const meta = Object.fromEntries(rows.map(r => [r.key, r.value]));
    return {
      ready: true,
      release: meta.release || 'unknown',
      docCount: Number(meta.doc_count || 0),
      builtAt: meta.built_at || null,
    };
  }

  queryContext(input) {
    return this.#withIndex(db => this.#queryContext(input, db));
  }

  #queryContext(input, db) {
    const statusInfo = this.#readIndexStatus(db);
    if (!statusInfo.ready) {
      return {
        status: 'unavailable',
        release: 'unavailable',
        evidence: [],
        limitations: ['검색 색인이 아직 준비되지 않았거나 점검 중입니다.'],
        next_step: '서버 관리자에게 색인 상태 확인(update-index)을 요청하세요.',
      };
    }

    const questionSummary = String(input.question_summary ?? '').trim();
    const e3dVersion = String(input.e3d_version ?? '').trim();
    const moduleHint = String(input.module ?? '').trim();
    const symbols = (Array.isArray(input.symbols) ? input.symbols : [])
      .map(s => String(s ?? '').trim())
      .filter(Boolean)
      .slice(0, 8);
    const keywords = (Array.isArray(input.keywords) ? input.keywords : [])
      .map(k => String(k ?? '').trim())
      .filter(Boolean)
      .slice(0, 8);

    const combinedCheck = [questionSummary, ...symbols, ...keywords].join(' ');
    if (SUSPICIOUS_BULK_OR_INJECTION_RE.test(combinedCheck)) {
      return {
        status: 'need_info',
        release: statusInfo.release,
        evidence: [],
        limitations: [
          '임의 파일 경로, SQL 구문, 전체 문서 목록 열거 또는 일괄 수집 요청은 허용되지 않습니다.',
        ],
        next_step: '구체적인 AVEVA E3D 명령어, PML 심볼, 속성명 또는 기술 기능 단위로 질문을 좁혀 다시 조회하세요.',
      };
    }

    const allExplicitTerms = [...symbols, ...keywords];
    const extractedFromSummary = extractSpecialTokens(questionSummary);
    const searchTokens = [...new Set([...allExplicitTerms, ...extractedFromSummary])].filter(t => t.length >= 1);

    if (questionSummary.length < 2 && searchTokens.length === 0) {
      return {
        status: 'need_info',
        release: statusInfo.release,
        evidence: [],
        limitations: ['질문 요약이나 검색 심볼/키워드가 너무 짧아 대상 E3D 기능을 특정할 수 없습니다.'],
        next_step: '확인하려는 E3D 모듈(예: MODEL, PARAGON, DRAW, PML)과 구체적인 심볼·명령어를 포함해 재조회하세요.',
      };
    }

    const requestedVersion = getVersionParts(e3dVersion);
    const matchers = [...new Map(symbols.map(symbol => {
      const key = normalizeSymbolKey(symbol);
      return [key, { symbol, key, pattern: symbolPattern(key) }];
    })).values()];
    const explicitKeys = new Set(matchers.map(({ key }) => key));
    const scores = new Map();
    const scoreFor = id => {
      if (!scores.has(id)) scores.set(id, { score: 0, reasons: new Set(), matches: new Map() });
      return scores.get(id);
    };

    const exactLookup = db.prepare(
      'SELECT doc_id, raw_value, kind, norm_key FROM symbol_lookup WHERE norm_key = ? OR bare_key = ?'
    );
    const partialLookup = db.prepare(
      "SELECT doc_id, raw_value, kind, norm_key FROM symbol_lookup WHERE norm_key LIKE ? ESCAPE '\\' ORDER BY doc_id, norm_key LIMIT 40"
    );
    const keys = new Set([...symbols, ...keywords, ...extractedFromSummary.slice(0, 12)].map(normalizeSymbolKey));
    for (const key of keys) {
      const explicit = explicitKeys.has(key);
      const rows = exactLookup.all(key, stripLeadingPmlSigils(key) || key);
      if (key.length >= 3) rows.push(...partialLookup.all('%' + key.replace(/[\\%_]/g, '\\$&') + '%'));

      // Repeated aliases and substring hits contribute only once per document and query term.
      const strongest = new Map();
      for (const row of rows) {
        const exact = row.norm_key === key;
        const weight = exact ? (row.kind === 'symbol' ? 42 : 34) : 8;
        if (weight > (strongest.get(row.doc_id)?.weight ?? 0)) {
          strongest.set(row.doc_id, { exact, weight, value: row.raw_value });
        }
      }
      for (const [id, { exact, weight, value }] of strongest) {
        const stat = scoreFor(id);
        stat.score += explicit ? weight : Math.round(weight / 3);
        stat.reasons.add(value);
        if (explicit) stat.matches.set(key, exact ? 'exact' : 'partial');
      }
    }

    // 2. FTS5 BM25 search (OR across sanitized tokens for recall + weighted columns)
    const ftsTokens = [
      ...new Set(
        [...symbols, ...keywords, ...extractedFromSummary]
          .flatMap(t => t.split(/\s+/))
          .map(t => t.trim())
          .filter(t => t.length >= 2 && !/^(?:AND|OR|NOT|NEAR)$/i.test(t))
      ),
    ].slice(0, 20);

    if (ftsTokens.length > 0) {
      const ftsQuery = ftsTokens.map(escapeFtsToken).join(' OR ');
      try {
        const ftsRows = db
          .prepare(
            `SELECT id, bm25(documents_fts, 0.0, 8.0, 12.0, 6.0, 2.0, 1.5) AS rank
             FROM documents_fts
             WHERE documents_fts MATCH ?
             ORDER BY rank ASC
             LIMIT 35`
          )
          .all(ftsQuery);
        for (let idx = 0; idx < ftsRows.length; idx++) {
          const row = ftsRows[idx];
          const bm25Boost = Math.max(4, 36 - idx * 1.1) + Math.min(25, Math.abs(Number(row.rank || 0)) * 1.5);
          scoreFor(row.id).score += bm25Boost;
        }
      } catch {
        // Fallback if a rare FTS syntax token occurs: symbol lookup still holds results
      }
    }

    const blank = {
      status: 'no_evidence',
      release: statusInfo.release,
      evidence: [],
      symbol_matches: matchers.map(({ symbol }) => ({ symbol, match: 'missing' })),
      limitations: [],
      next_step: '핵심 심볼의 철자와 접두사, 명령 원형을 확인하고 조회 범위를 좁히세요.',
    };
    const lengthOf = response => JSON.stringify(response, null, 2).length;
    const noEvidence = reason => {
      blank.limitations = [reason];
      if (lengthOf(blank) > this.maxResponseChars) blank.symbol_matches = [];
      return blank;
    };
    if (!scores.size) {
      return noEvidence('색인에 일치하는 근거가 없습니다. 검색 미적중만으로 기능의 유무를 판단할 수 없습니다.');
    }

    const exactCounts = new Map([...scores].map(([id, { matches }]) =>
      [id, [...matches.values()].filter(match => match === 'exact').length]));
    const candidateIds = [...scores.keys()]
      .sort((left, right) =>
        exactCounts.get(right) - exactCounts.get(left) || scores.get(right).score - scores.get(left).score || left.localeCompare(right))
      .slice(0, 60);
    const getDocs = ids => {
      if (!ids.length) return [];
      const placeholders = ids.map(() => '?').join(',');
      return db.prepare('SELECT * FROM documents WHERE id IN (' + placeholders + ')')
        .all(...ids).map(row => this.#parseDocRow(row));
    };
    const modKey = moduleHint.toLowerCase().replace(/[^a-z0-9-]/g, '');
    const domains = Object.hasOwn(MODULE_DOMAIN_BOOST_MAP, modKey) ? MODULE_DOMAIN_BOOST_MAP[modKey] : [modKey];
    const candidates = getDocs(candidateIds).map(doc => {
      const stat = scores.get(doc.id);
      const body = normalizeSymbolKey(doc.body);
      const exactCount = matchers.filter(({ key, pattern }) => stat.matches.get(key) === 'exact' || pattern.test(body)).length;
      const domainRank = doc.domain === domains[0] ? 2 : domains.includes(doc.domain) ? 1 : 0;
      const versionMatch = classifyVersion(doc.applies_to, requestedVersion);
      return { doc, stat, exactCount, domainRank, versionMatch };
    });
    candidates.sort((left, right) => {
      const relevance = right.exactCount - left.exactCount;
      if (relevance) return relevance;
      if (right.exactCount) {
        const scope = right.domainRank - left.domainRank || VERSION_RANK[right.versionMatch] - VERSION_RANK[left.versionMatch];
        if (scope) return scope;
      }
      return (right.stat.score + 16 * right.domainRank) - (left.stat.score + 16 * left.domainRank)
        || left.doc.id.localeCompare(right.doc.id);
    });

    const relatedIds = candidates[0]?.doc.related
      .map(({ id }) => id).filter(id => !candidateIds.includes(id)).slice(0, 3) ?? [];
    for (const doc of getDocs(relatedIds)) {
      candidates.push({ doc, stat: { reasons: new Set(), matches: new Map() }, versionMatch: classifyVersion(doc.applies_to, requestedVersion) });
    }

    const response = { ...blank, status: 'found', evidence: [] };
    const notices = {
      symbols: '일부 심볼은 부분 일치하거나 확인되지 않았습니다.',
      version: '요청 버전에 직접 대응하는 근거가 부족합니다. 이전 자료는 호환 조건을 확인하세요.',
      size: '응답 한도로 일부 근거가 생략됐습니다.',
    };
    const nextStep = '본문의 구문과 적용 조건을 확인하세요. 필요한 근거가 빠졌으면 핵심 심볼로 한 번 더 조회하세요.';
    const reserved = { ...response, limitations: Object.values(notices), next_step: nextStep };
    let omittedForSize = false;

    for (const { doc, stat, versionMatch } of candidates) {
      if (response.evidence.length >= this.maxEvidenceCount) break;
      const packed = { ...reserved, evidence: response.evidence };
      const remaining = this.maxResponseChars - lengthOf(packed);
      const entryOverhead = lengthOf({ evidence: [] });
      const entry = {
        evidence_id: doc.id,
        title: doc.title,
        domain: doc.domain,
        applies_to_status: doc.applies_to_status,
        applies_to: doc.applies_to_status === 'specified'
          ? doc.applies_to
          : [{ product: 'AVEVA E3D (적용 버전 메타데이터 미상)', releases: ['unknown'] }],
        version_match: versionMatch,
        matched_symbols: [...stat.reasons].slice(0, 8),
        symbols: doc.symbols.slice(0, 12),
        exact_symbols: [],
        partial_symbols: [],
        conditions_and_exceptions: doc.highlights,
        related_contrasts: doc.related.slice(0, 5),
        content: '',
      };
      const fits = () => lengthOf({ evidence: [entry] }) - entryOverhead <= remaining;
      if (!fits()) {
        omittedForSize = true;
        entry.related_contrasts = [];
        if (!fits()) entry.conditions_and_exceptions = [];
        if (!fits()) continue;
      }

      const { blocks, complete } = parseMarkdown(doc.body);
      const addContent = (text, full = false) => {
        entry.content = text;
        entry.exact_symbols = [];
        entry.partial_symbols = [];
        const searchable = normalizeSymbolKey(text);
        for (const { symbol, key, pattern } of matchers) {
          if (pattern.test(searchable) || (full && stat.matches.get(key) === 'exact')) entry.exact_symbols.push(symbol);
          else if (stat.matches.has(key)) entry.partial_symbols.push(symbol);
        }
      };
      if (complete && blocks.length) {
        addContent(doc.body, true);
        if (fits()) {
          response.evidence.push(entry);
          continue;
        }
      }

      omittedForSize = true;
      entry.related_contrasts = [];
      const priorities = excerptBlocks(blocks, matchers);
      const selected = new Set();
      const renderSelected = () => renderBlocks(blocks.filter((_, index) => selected.has(index)));
      const addBlocks = () => {
        for (const { index } of priorities) {
          selected.add(index);
          addContent(renderSelected());
          if (!fits()) selected.delete(index);
        }
      };
      addBlocks();
      if (!selected.size && entry.conditions_and_exceptions.length) {
        entry.conditions_and_exceptions = [];
        addBlocks();
      }
      if (selected.size) {
        addContent(renderSelected());
        response.evidence.push(entry);
      }
    }

    if (!response.evidence.length) return noEvidence('응답 한도 안에 완결된 근거를 담지 못했습니다.');
    response.symbol_matches = matchers.map(({ symbol }) => {
      const exact = response.evidence.some(entry => entry.exact_symbols.includes(symbol));
      const partial = response.evidence.some(entry => entry.partial_symbols.includes(symbol));
      return { symbol, match: exact ? 'exact' : partial ? 'partial' : 'missing' };
    });
    if (response.symbol_matches.some(({ match }) => match !== 'exact')) response.limitations.push(notices.symbols);
    if (requestedVersion && !response.evidence.some(entry => entry.version_match === 'match')) response.limitations.push(notices.version);
    if (omittedForSize) response.limitations.push(notices.size);
    response.next_step = nextStep;
    return response;
  }

  #parseDocRow(row) {
    return {
      id: row.id,
      title: row.title,
      domain: row.domain,
      applies_to_status: row.applies_to_status,
      applies_to: JSON.parse(row.applies_to_json || '[]'),
      symbols: JSON.parse(row.symbols_json || '[]'),
      aliases: JSON.parse(row.aliases_json || '[]'),
      related: JSON.parse(row.related_json || '[]'),
      highlights: JSON.parse(row.highlights_json || '[]'),
      body: row.body,
      char_len: row.char_len,
    };
  }

}
