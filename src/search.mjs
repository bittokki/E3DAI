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

    const scoreByDoc = new Map();
    const matchedReasons = new Map();

    const addScore = (docId, delta, reason) => {
      scoreByDoc.set(docId, (scoreByDoc.get(docId) || 0) + delta);
      if (reason) {
        if (!matchedReasons.has(docId)) matchedReasons.set(docId, new Set());
        matchedReasons.get(docId).add(reason);
      }
    };

    // 1. Exact and bare symbol / alias lookup
    const exactLookupStmt = db.prepare(
      'SELECT doc_id, raw_value, kind FROM symbol_lookup WHERE norm_key = ? OR bare_key = ?'
    );
    const partialLookupStmt = db.prepare(
      'SELECT doc_id, raw_value, kind FROM symbol_lookup WHERE norm_key LIKE ? LIMIT 40'
    );

    const candidateSymbolTerms = [...new Set([...symbols, ...keywords, ...extractedFromSummary.slice(0, 12)])];
    for (const term of candidateSymbolTerms) {
      const nk = normalizeSymbolKey(term);
      const bk = stripLeadingPmlSigils(term);
      if (!nk) continue;
      const isExplicitSymbol = symbols.some(s => normalizeSymbolKey(s) === nk);

      const exactRows = exactLookupStmt.all(nk, bk || nk);
      for (const r of exactRows) {
        const weight = r.kind === 'symbol' ? (isExplicitSymbol ? 70 : 50) : 35;
        addScore(r.doc_id, weight, r.raw_value);
      }

      if (nk.length >= 3) {
        const likePattern = `%${nk.replace(/[%_]/g, '')}%`;
        const partialRows = partialLookupStmt.all(likePattern);
        for (const r of partialRows) {
          addScore(r.doc_id, r.kind === 'symbol' ? 18 : 10, r.raw_value);
        }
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
          addScore(row.id, bm25Boost, null);
        }
      } catch {
        // Fallback if a rare FTS syntax token occurs: symbol lookup still holds results
      }
    }

    if (scoreByDoc.size === 0) {
      return {
        status: 'no_evidence',
        release: statusInfo.release,
        evidence: [],
        limitations: [
          '요청한 심볼과 키워드에 일치하는 근거를 현재 색인에서 찾지 못했습니다.',
          '검색 미적중은 AVEVA E3D에 해당 기능이 존재하지 않는다는 증거가 아닙니다.',
        ],
        next_step:
          '철자나 PML 접두사(!!, !, $M), 영문 명령어 원형 또는 상위 개념 키워드로 바꾸어 재조회하거나, 미확인 사항임을 명시해 답변하세요.',
      };
    }

    // Fetch candidate documents for soft domain/version boosting and related linking
    const topCandidateIds = [...scoreByDoc.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 20)
      .map(([id]) => id);

    const placeholders = topCandidateIds.map(() => '?').join(',');
    const docRows = db
      .prepare(`SELECT * FROM documents WHERE id IN (${placeholders})`)
      .all(...topCandidateIds);
    const docMap = new Map(docRows.map(r => [r.id, this.#parseDocRow(r)]));

    // Soft boosts for module & e3d_version (never hard-exclude engineering-reference or unknown applies_to)
    const modKey = moduleHint.toLowerCase().replace(/[^a-z0-9-]/g, '');
    const preferredDomains = new Set([
      ...(MODULE_DOMAIN_BOOST_MAP[modKey] || []),
      ...(modKey ? [modKey] : []),
    ]);
    const verNorm = e3dVersion.toLowerCase();

    for (const [id, doc] of docMap.entries()) {
      let bonus = 0;
      if (preferredDomains.size > 0) {
        if (preferredDomains.has(doc.domain)) bonus += 16;
        else if (doc.domain === 'engineering-reference') bonus += 6;
      }
      if (verNorm && verNorm !== 'unknown' && verNorm !== '미상') {
        const matchesRelease = doc.applies_to.some(
          a =>
            a.releases.some(r => r.toLowerCase().includes(verNorm) || verNorm.includes(r.toLowerCase())) ||
            a.product.toLowerCase().includes(verNorm)
        );
        if (matchesRelease) bonus += 10;
      }
      if (bonus > 0) addScore(id, bonus, null);
    }

    const rankedIds = [...docMap.keys()].sort(
      (a, b) => (scoreByDoc.get(b) || 0) - (scoreByDoc.get(a) || 0) || a.localeCompare(b)
    );

    // Consider high-value 1-hop related docs from the #1 hit if there's budget and strong relevance
    const primaryDoc = docMap.get(rankedIds[0]);
    const candidatePool = [...rankedIds];
    if (primaryDoc && primaryDoc.related.length > 0) {
      const missingRelIds = primaryDoc.related
        .map(r => r.id)
        .filter(id => !docMap.has(id))
        .slice(0, 3);
      if (missingRelIds.length > 0) {
        const relPlaceholders = missingRelIds.map(() => '?').join(',');
        const relRows = db
          .prepare(`SELECT * FROM documents WHERE id IN (${relPlaceholders})`)
          .all(...missingRelIds);
        for (const r of relRows) {
          const parsed = this.#parseDocRow(r);
          docMap.set(parsed.id, parsed);
          // Insert right after top direct matches if direct matches are few, or as supplementary contrast
          if (!candidatePool.includes(parsed.id)) {
            candidatePool.splice(Math.min(2, candidatePool.length), 0, parsed.id);
          }
        }
      }
    }

    // Pack complete evidence units within maxEvidenceCount and maxResponseChars without mid-doc truncation
    const selectedEvidence = [];
    const omittedForSize = [];
    const envelopeOverheadChars = 1400;
    const charBudget = Math.max(1500, this.maxResponseChars - envelopeOverheadChars);
    let usedChars = 0;

    for (const id of candidatePool) {
      if (selectedEvidence.length >= this.maxEvidenceCount) break;
      const doc = docMap.get(id);
      if (!doc) continue;

      const evItem = {
        evidence_id: doc.id,
        title: doc.title,
        domain: doc.domain,
        applies_to_status: doc.applies_to_status,
        applies_to:
          doc.applies_to_status === 'specified'
            ? doc.applies_to
            : [{ product: 'AVEVA E3D (적용 버전 메타데이터 미상)', releases: ['unknown'] }],
        matched_symbols: [...(matchedReasons.get(doc.id) || [])].slice(0, 8),
        symbols: doc.symbols.slice(0, 12),
        conditions_and_exceptions: doc.highlights,
        related_contrasts: doc.related.slice(0, 5),
        content: doc.body,
      };

      const serializedLen = JSON.stringify(evItem, null, 2).length;
      if (usedChars + serializedLen > charBudget) {
        if (selectedEvidence.length === 0) {
          const baseMetaLen = JSON.stringify({ ...evItem, content: '' }, null, 2).length;
          const bodyBudget = Math.max(800, charBudget - baseMetaLen - 250);
          const wholeSections = this.#fitCompleteUnits(doc.body, bodyBudget);
          evItem.content = wholeSections.text;
          if (wholeSections.omittedHeadings.length > 0) {
            evItem.conditions_and_exceptions = [
              ...evItem.conditions_and_exceptions,
              `응답 길이 제한(${this.maxResponseChars}자)으로 생략된 하위 절: ${wholeSections.omittedHeadings.join(', ')}`,
            ];
          }
          selectedEvidence.push(evItem);
          usedChars += JSON.stringify(evItem, null, 2).length;
        } else {
          omittedForSize.push({ id: doc.id, title: doc.title, symbols: doc.symbols.slice(0, 3) });
        }
        continue;
      }

      selectedEvidence.push(evItem);
      usedChars += serializedLen;
    }

    const limitations = [];
    if (selectedEvidence.some(e => e.applies_to_status === 'unknown')) {
      limitations.push(
        '일부 근거 문서는 특정 E3D 세부 릴리스 번호가 명시되지 않은 공통 기술/공학 기준(applies_to_status: unknown)이므로, 설치 환경 사양에 의존하는 세부 항목은 실제 프로젝트 설정과 대조해야 합니다.'
      );
    }
    if (omittedForSize.length > 0) {
      const hintList = omittedForSize
        .slice(0, 3)
        .map(o => `${o.title}${o.symbols.length ? ` (${o.symbols.join(', ')})` : ''}`)
        .join('; ');
      limitations.push(
        `단일 응답 한도(최대 ${this.maxEvidenceCount}건 / ${this.maxResponseChars}자) 보호를 위해 문서를 중간 절단하지 않고 추가 후보를 제외했습니다: ${hintList}`
      );
    }
    const topScore = scoreByDoc.get(rankedIds[0]) || 0;
    const isWeakMatch = topScore < 20;

    const responseObj = {
      status: 'found',
      release: statusInfo.release,
      evidence: selectedEvidence,
      limitations,
      next_step: isWeakMatch
        ? '부분 일치 근거만 확인되었습니다. 핵심 명령어·심볼이 더 있다면 symbols에 지정하여 좁혀 조회하고, 확인되지 않은 동작은 단정하지 마세요.'
        : omittedForSize.length > 0
          ? '충분한 근거가 확보되었다면 바로 답변을 작성하고, 제외된 대조 항목이 결론에 필수적인 경우에만 해당 심볼로 1회 추가 조회하세요.'
          : '반환된 근거의 적용 조건과 예외를 대조해 답변을 작성하고, 충분한 근거가 확보되었으므로 추가 조회를 멈추세요.',
    };

    while (JSON.stringify(responseObj, null, 2).length > this.maxResponseChars && responseObj.evidence.length > 1) {
      responseObj.evidence.pop();
    }

    return responseObj;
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

  #fitCompleteUnits(body, maxSerializedChars) {
    const sections = body.split(/(?=^##\s+)/m);
    let acc = '';
    const omittedHeadings = [];

    const fits = str => JSON.stringify(str).length <= maxSerializedChars;

    for (const sec of sections) {
      const candidate = acc ? `${acc}${sec}` : sec;
      if (fits(candidate)) {
        acc = candidate;
      } else if (!acc) {
        // Split single oversized section into complete blocks (fenced code blocks or paragraphs), never mid-fence
        const blocks = sec.match(/```[\s\S]*?```|(?:(?!```)[^\n]+\n?)+/g) || [sec];
        for (const blk of blocks) {
          const next = acc ? `${acc}\n${blk.trim()}` : blk.trim();
          if (fits(next)) {
            acc = next;
          } else {
            break;
          }
        }
        const hm = sec.match(/^##\s+(.+)$/m);
        if (hm) omittedHeadings.push(`${hm[1].trim()} (하위 블록 일부)`);
      } else {
        const hm = sec.match(/^##\s+(.+)$/m);
        if (hm) omittedHeadings.push(hm[1].trim());
      }
    }
    return { text: acc.trim(), omittedHeadings };
  }
}
