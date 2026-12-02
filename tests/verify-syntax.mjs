import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildCorpusIndex } from '../src/indexer.mjs';
import { SearchEngine } from '../src/search.mjs';

function writeFixture(corpusDir, {
  id, symbols, aliases = [], release = '3.1', domain = 'pml', body,
}) {
  const domainDir = path.join(corpusDir, domain);
  fs.mkdirSync(domainDir, { recursive: true });
  fs.writeFileSync(path.join(domainDir, `${id}.md`), [
    '---',
    `id: ${id}`,
    `title: ${id}`,
    ...(release ? [
      'applies_to:',
      '  - product: AVEVA E3D Design',
      `    releases: ["${release}"]`,
    ] : []),
    `symbols: ${JSON.stringify(symbols)}`,
    `aliases: ${JSON.stringify(aliases)}`,
    '---',
    `# ${id}`,
    '',
    body,
    '',
  ].join('\n'), 'utf8');
}

function query(engine, symbols, { summary = symbols.join(' '), version = '3.1', module = 'PML' } = {}) {
  return engine.queryContext({ question_summary: summary, symbols, e3d_version: version, module });
}

function assertSymbolMatches(result, expected) {
  assert.deepEqual(result.symbol_matches, expected.map(([symbol, match]) => ({ symbol, match })));
}

export function verifySyntaxFixtures(workDir) {
  const corpusDir = path.join(workDir, 'syntax-fixtures');
  const indexDbPath = path.join(workDir, 'syntax-fixtures.sqlite');
  const versions = [
    ['collect-current', '3.1', 'match'],
    ['collect-earlier', '2.1', 'older'],
    ['collect-later', '13.1', 'other'],
    ['collect-untagged', null, 'unknown'],
  ];
  for (const [id, release] of versions) {
    writeFixture(corpusDir, {
      id, release, symbols: ['VAR COLLECT'], aliases: ['FIXTURE COLLECT'],
      body: '```pml\nVAR !selection COLLECT ALL PIPE FOR CE\n```',
    });
  }
  writeFixture(corpusDir, {
    id: 'collection-object', symbols: ['COLLECTION'],
    body: '```pml\n!selection = OBJECT COLLECTION()\n```',
  });
  writeFixture(corpusDir, {
    id: 'prefix-decoys', domain: 'modelling',
    symbols: Array.from({ length: 24 }, (_, n) => `WRAPPER VAR COLLECT SUFFIX ${n}`),
    body: 'This is a fixture document for unrelated wrappers.',
  });
  writeFixture(corpusDir, {
    id: 'global-example', symbols: ['!!fixtureScope'],
    body: '```pml\n!!fixtureScope = 1\n```',
  });
  writeFixture(corpusDir, {
    id: 'whole-fence', symbols: ['FIXTURELONG'],
    body: [
      '## 1. Background',
      `Background ${'description '.repeat(700)}`,
      '## 3. 구문·절차 및 완결 예제',
      '```pml',
      '## Fixture marker',
      'Q FIXTURELONG',
      '```',
    ].join('\n'),
  });
  writeFixture(corpusDir, {
    id: 'oversized-fence', symbols: ['FIXTURETOOLONG'],
    body: ['## Syntax', '```pml', 'Q FIXTURETOOLONG', 'Q VAR !value\n'.repeat(200), '```'].join('\n'),
  });
  buildCorpusIndex({ corpusDir, indexDbPath });
  const engine = new SearchEngine({ indexDbPath, maxEvidenceCount: 8 });

  const command = query(engine, ['VAR COLLECT']);
  assert.equal(command.status, 'found');
  assert.equal(command.evidence[0]?.evidence_id, 'collect-current');
  assertSymbolMatches(command, [['VAR COLLECT', 'exact']]);
  for (const [id, , expectedVersion] of versions) {
    const evidence = command.evidence.find(item => item.evidence_id === id);
    assert.equal(evidence?.version_match, expectedVersion, `Fixture version for ${id}`);
  }
  assert.equal(query(engine, ['VAR COLLECT'], { version: '13.1' }).evidence[0]?.evidence_id, 'collect-later');

  const alias = query(engine, ['FIXTURE COLLECT']);
  assert.equal(alias.evidence[0]?.evidence_id, 'collect-current');
  assertSymbolMatches(alias, [['FIXTURE COLLECT', 'exact']]);

  const multiple = query(engine, ['VAR COLLECT', 'COLLECTION', 'DefinitelyMissingFixture()']);
  assertSymbolMatches(multiple, [
    ['VAR COLLECT', 'exact'], ['COLLECTION', 'exact'], ['DefinitelyMissingFixture()', 'missing'],
  ]);
  assert.ok(multiple.evidence.every(item => !item.exact_symbols.includes('DefinitelyMissingFixture()')));
  assert.ok(multiple.evidence.every(item => !item.exact_symbols.some(symbol => item.partial_symbols.includes(symbol))));

  const global = query(engine, ['!!fixtureScope']);
  assert.equal(global.evidence[0]?.evidence_id, 'global-example');
  assertSymbolMatches(global, [['!!fixtureScope', 'exact']]);
  const local = query(engine, ['!fixtureScope']);
  assert.equal(local.evidence[0]?.evidence_id, 'global-example');
  assertSymbolMatches(local, [['!fixtureScope', 'partial']]);

  const unknown = query(engine, ['AnotherMissingFixture()']);
  assert.equal(unknown.status, 'no_evidence');
  assert.deepEqual(unknown.evidence, []);
  assertSymbolMatches(unknown, [['AnotherMissingFixture()', 'missing']]);

  const tightBudget = 1700;
  const limited = query(new SearchEngine({ indexDbPath, maxResponseChars: tightBudget }), ['FIXTURELONG']);
  assert.equal(limited.status, 'found');
  assert.ok(JSON.stringify(limited, null, 2).length <= tightBudget);
  assert.match(limited.evidence[0]?.content || '', /```pml\n## Fixture marker\nQ FIXTURELONG\n```/);
  assert.equal((limited.evidence[0].content.match(/^```/gm) || []).length, 2);

  const minimumBudget = 1000;
  const tooLarge = query(new SearchEngine({ indexDbPath, maxResponseChars: minimumBudget }), ['FIXTURETOOLONG']);
  assert.ok(JSON.stringify(tooLarge, null, 2).length <= minimumBudget);
  assert.equal(tooLarge.status, 'no_evidence');
  assert.deepEqual(tooLarge.evidence, []);

  return 'Exact commands and aliases, partial sigils, unknown symbols, version mismatches, and complete examples under response limits';
}

export function verifyCorpusSyntax(indexDbPath) {
  const engine = new SearchEngine({ indexDbPath });
  const checks = [
    {
      symbols: ['VAR COLLECT'], domain: 'pml',
      patterns: [/^\s*VAR\s+!\w+\s+COLLECT\b/im],
    },
    {
      symbols: ['COLLECTION'], domain: 'pml',
      patterns: [/\bOBJECT\s+COLLECTION\(\)/i, /\.Results\(\)/i],
    },
    {
      symbols: ['HANDLE ANY', 'ENDHANDLE'], domain: 'pml',
      patterns: [/^\s*HANDLE\s+ANY\b/im, /^\s*ENDHANDLE\b/im],
    },
    {
      symbols: ['BeforeCellUpdate', 'AfterCellUpdate'], domain: 'pmlnet', module: 'PMLNET',
      patterns: [/!arguments\s+is\s+ARRAY/i, /\bNo Arguments\b/i, /\bBeforeCellUpdate\b/],
    },
    {
      symbols: ['PML REHASH ALL', 'PML INDEX'], domain: 'pml',
      patterns: [/^\s*PML REHASH ALL\s*$/im, /^\s*PML INDEX\s*$/im],
    },
    {
      symbols: ['Sort()', 'Invert()'], domain: 'pml',
      patterns: [/\.Sort\(\)/i, /\.Invert\(\)/i],
    },
  ];

  for (const check of checks) {
    const result = query(engine, check.symbols, { module: check.module });
    const label = check.symbols.join(' / ');
    assert.equal(result.status, 'found', label);
    assertSymbolMatches(result, check.symbols.map(symbol => [symbol, 'exact']));
    assert.ok(result.evidence.some(item => item.domain === check.domain
      && item.version_match === 'match'
      && check.patterns.every(pattern => pattern.test(item.content))),
    `Missing E3D 3.1 syntax or contract evidence for ${label}`);
  }

  return `${checks.length} representative queries returned exact symbols and E3D 3.1 syntax or contract evidence`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const tempDir = fs.realpathSync(os.tmpdir());
  const workDir = fs.mkdtempSync(path.join(tempDir, 'e3dai-syntax-'));
  try {
    console.log(verifySyntaxFixtures(workDir));
  } finally {
    assert.equal(path.dirname(fs.realpathSync(workDir)), tempDir);
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}
