import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const ALLOWED_DOMAINS = [
  'platform-db-admin',
  'pml',
  'pmlnet',
  'catalogue-spec',
  'modelling',
  'drawing-isodraft',
  'integration',
  'engineering-reference',
];

function stripQuotes(str) {
  const s = String(str ?? '').trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).replace(/\\"/g, '"').replace(/\\'/g, "'");
  }
  return s;
}

function parseInlineArray(str) {
  const inner = str.trim().slice(1, -1).trim();
  if (!inner) return [];
  const items = [];
  let current = '';
  let quote = null;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote) {
      if (ch === quote && inner[i - 1] !== '\\') quote = null;
      current += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
    } else if (ch === ',') {
      items.push(stripQuotes(current));
      current = '';
    } else {
      current += ch;
    }
  }
  if (current.trim()) items.push(stripQuotes(current));
  return items;
}

export function parseFrontmatterYaml(yamlText) {
  const lines = yamlText.replace(/\r\n/g, '\n').split('\n');
  const result = {};
  let currentKey = null;
  let currentObj = null;
  let currentNestedKey = null;

  for (let idx = 0; idx < lines.length; idx++) {
    const raw = lines[idx];
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    const indent = raw.search(/\S/);
    const trimmed = raw.trim();

    if (indent === 0) {
      const m = trimmed.match(/^([A-Za-z0-9_]+)\s*:\s*(.*)$/);
      if (!m) throw new Error(`Invalid frontmatter line ${idx + 1}`);
      currentKey = m[1];
      const rest = m[2].trim();
      currentObj = null;
      currentNestedKey = null;
      if (rest === '') {
        result[currentKey] = [];
      } else if (rest.startsWith('[') && rest.endsWith(']')) {
        result[currentKey] = parseInlineArray(rest);
      } else {
        result[currentKey] = stripQuotes(rest);
      }
      continue;
    }

    if (trimmed.startsWith('- ') && indent <= 4 && (!currentNestedKey || indent <= 2)) {
      if (!Array.isArray(result[currentKey])) {
        result[currentKey] = [];
      }
      const afterDash = trimmed.slice(2).trim();
      const kv = afterDash.match(/^([A-Za-z0-9_]+)\s*:\s*(.*)$/);
      if (kv) {
        currentObj = {};
        currentNestedKey = null;
        const val = kv[2].trim();
        currentObj[kv[1]] = val === '' ? [] : val.startsWith('[') && val.endsWith(']') ? parseInlineArray(val) : stripQuotes(val);
        if (val === '') currentNestedKey = kv[1];
        result[currentKey].push(currentObj);
      } else {
        currentObj = null;
        currentNestedKey = null;
        result[currentKey].push(stripQuotes(afterDash));
      }
      continue;
    }

    if (currentObj && trimmed.startsWith('- ') && currentNestedKey) {
      if (!Array.isArray(currentObj[currentNestedKey])) {
        currentObj[currentNestedKey] = [];
      }
      currentObj[currentNestedKey].push(stripQuotes(trimmed.slice(2)));
      continue;
    }

    if (currentObj) {
      const kv = trimmed.match(/^([A-Za-z0-9_]+)\s*:\s*(.*)$/);
      if (kv) {
        const val = kv[2].trim();
        if (val === '') {
          currentObj[kv[1]] = [];
          currentNestedKey = kv[1];
        } else if (val.startsWith('[') && val.endsWith(']')) {
          currentObj[kv[1]] = parseInlineArray(val);
          currentNestedKey = null;
        } else {
          currentObj[kv[1]] = stripQuotes(val);
          currentNestedKey = null;
        }
      }
    }
  }
  return result;
}

function normalizeAppliesTo(rawApplies) {
  if (!rawApplies) return { status: 'unknown', items: [] };
  const arr = Array.isArray(rawApplies) ? rawApplies : [rawApplies];
  const items = [];
  for (const entry of arr) {
    if (typeof entry === 'string' && entry.trim()) {
      items.push({ product: entry.trim(), releases: [] });
    } else if (entry && typeof entry === 'object' && entry.product) {
      const releases = Array.isArray(entry.releases)
        ? entry.releases.map(r => String(r).trim()).filter(Boolean)
        : entry.releases
          ? [String(entry.releases).trim()]
          : [];
      items.push({ product: String(entry.product).trim(), releases });
    }
  }
  return {
    status: items.length > 0 ? 'specified' : 'unknown',
    items,
  };
}

function normalizeRelated(rawRelated) {
  if (!Array.isArray(rawRelated)) return [];
  const out = [];
  for (const entry of rawRelated) {
    if (typeof entry === 'string' && entry.trim()) {
      out.push({ id: entry.trim(), relation: '' });
    } else if (entry && typeof entry === 'object' && entry.id) {
      out.push({
        id: String(entry.id).trim(),
        relation: entry.relation ? String(entry.relation).trim() : '',
      });
    }
  }
  return out;
}

/**
 * Removes internal relative markdown file links such as (../pml/doc-id.md) or (./doc-id.md)
 * and converts them into neutral document ID references (doc:doc-id) so no internal file paths leak.
 */
export function sanitizeBodyForExternalOutput(body) {
  return body
    .replace(/\]\((?:\.\.\/|\.\/)?(?:[a-z0-9-]+\/)?([a-z0-9-]+)\.md(#[^)]+)?\)/gi, '](doc:$1)')
    .trim();
}

/**
 * Extracts key preconditions and failure/exception highlights from standard DR-DCI sections
 * without fabricating anything absent from the source text.
 */
export function extractSectionHighlights(body) {
  const sections = body.split(/^##\s+/m).slice(1);
  const extracted = [];
  for (const sec of sections) {
    const firstNl = sec.indexOf('\n');
    if (firstNl < 0) continue;
    const heading = sec.slice(0, firstNl).trim();
    if (/(?:적용\s*조건|전제|주의사항|실패|예외|한계|제한)/.test(heading)) {
      const lines = sec
        .slice(firstNl + 1)
        .split(/\r?\n/)
        .map(l => l.trim())
        .filter(l => l.startsWith('- ') || l.startsWith('* ') || /^\d+\.\s/.test(l))
        .slice(0, 4)
        .map(l => l.replace(/^[-*]\s+|\d+\.\s+/, '').trim());
      if (lines.length > 0) {
        extracted.push(...lines);
      }
    }
  }
  return extracted.slice(0, 6);
}

function walkDomainMarkdownFiles(dir) {
  if (!fs.existsSync(dir)) return [];
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walkDomainMarkdownFiles(full));
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
      if (entry.name === '_MAP.md' || entry.name === '_ROOT_MAP.md') continue;
      files.push(full);
    }
  }
  return files.sort();
}

export function loadCorpusReadOnly(corpusDir) {
  if (!fs.existsSync(corpusDir)) {
    throw new Error('Configured corpus directory was not found.');
  }

  const docs = [];
  const hashParts = [];

  for (const domain of ALLOWED_DOMAINS) {
    const domainDir = path.join(corpusDir, domain);
    for (const file of walkDomainMarkdownFiles(domainDir)) {
      const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
      const match = raw.match(/^---\s*\r?\n([\s\S]*?)^---\s*(?:\r?\n|$)/m);
      if (!match || match.index !== 0) {
        throw new Error(`Document missing YAML frontmatter in domain "${domain}".`);
      }
      const meta = parseFrontmatterYaml(match[1]);
      const body = raw.slice(match[0].length).trim();
      const stem = path.basename(file, path.extname(file));
      const id = String(meta.id || stem).trim();
      const h1Match = body.match(/^#\s+(.+)$/m);
      const title = String(meta.title || (h1Match ? h1Match[1].trim() : id)).trim();
      const docDomain = String(meta.domain || domain).trim();

      const applies = normalizeAppliesTo(meta.applies_to);
      const symbols = Array.isArray(meta.symbols) ? meta.symbols.map(s => String(s).trim()).filter(Boolean) : [];
      const aliases = Array.isArray(meta.aliases) ? meta.aliases.map(a => String(a).trim()).filter(Boolean) : [];
      const related = normalizeRelated(meta.related);
      const sanitizedBody = sanitizeBodyForExternalOutput(body);
      const highlights = extractSectionHighlights(sanitizedBody);

      const contentHash = crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
      hashParts.push(`${id}:${contentHash}`);

      docs.push({
        id,
        title,
        domain: docDomain,
        applies_to: applies.items,
        applies_to_status: applies.status,
        symbols,
        aliases,
        related,
        highlights,
        body: sanitizedBody,
        char_len: sanitizedBody.length,
      });
    }
  }

  docs.sort((a, b) => a.id.localeCompare(b.id));
  hashParts.sort();

  const corpusDigest = crypto.createHash('sha256').update(hashParts.join('\n'), 'utf8').digest('hex').slice(0, 12);
  const release = `e3dai-corpus-${docs.length}-${corpusDigest}`;

  return {
    release,
    docCount: docs.length,
    docs,
  };
}
