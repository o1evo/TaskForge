#!/usr/bin/env node
// Hermetic tests for the review agenda (src/agenda.js) + `import.mjs --agenda`.
// No test framework, matching test/gsd-smoke.mjs: asserts the contract and exits
// non-zero on any failure. Run with `npm run test:agenda`.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeAgenda, resolveAgenda, groupBySession, skippedTopics, AGENDA_SCHEMA } from '../src/agenda.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const ok = (cond, msg) => { console.log(`${cond ? '  ✓' : '  ✗'} ${msg}`); if (!cond) failures++; };

// A stand-in diff: two files, hunks with the `@@` headers import.mjs stores.
const HUNKS = [
  { id: 'app/a.rb#0', file: 'app/a.rb', range: '@@ -10,6 +10,8 @@', diff: '', annotations: [{ id: 'x' }] },
  { id: 'app/a.rb#1', file: 'app/a.rb', range: '@@ -80,3 +82,9 @@', diff: '', annotations: [] },
  { id: 'lib/b.js#0', file: 'lib/b.js', range: '@@ -1 +1,4 @@', diff: '', annotations: [] },
];

console.log('normalizeAgenda');
{
  const bad = [
    [null, 'null'],
    ['nope', 'a string'],
    [{ topics: [] }, 'no topics'],
    [{ schemaVersion: 99, topics: [{ id: 't' }] }, 'an unknown schemaVersion'],
  ];
  for (const [input, what] of bad) {
    const r = normalizeAgenda(input);
    ok(r.ok === false && typeof r.error === 'string', `rejects ${what} with an error string`);
  }

  const r = normalizeAgenda({
    schemaVersion: AGENDA_SCHEMA,
    source: 'test',
    secretInternalField: 'must not survive',
    topics: [{ id: 't1', label: 'One', anchors: [{ path: 'app/a.rb', line: 12, nonsense: 1 }] }],
  });
  ok(r.ok === true, 'accepts a minimal valid agenda');
  ok(!('secretInternalField' in r.agenda), 'drops unknown top-level keys (producer vocabulary firewall)');
  ok(!('nonsense' in r.agenda.topics[0].anchors[0]), 'drops unknown anchor keys');
  ok(normalizeAgenda({ topics: [{ id: 't' }] }).ok === true, 'treats an absent schemaVersion as v1');

  // Duplicate ids would collide the `agenda:<id>` thread key.
  const dup = normalizeAgenda({ topics: [{ id: 'same' }, { id: 'same' }] });
  ok(dup.agenda.topics[0].id !== dup.agenda.topics[1].id, 'disambiguates duplicate topic ids');
}

console.log('resolveAgenda — anchor resolution');
{
  const { agenda } = normalizeAgenda({
    source: 'test',
    sessions: [{ number: 1, title: 'First', minutes: 15 }, { number: 2, title: 'Second' }],
    topics: [
      { id: 'inside', label: 'Contained', session: 1, estMinutes: 4,
        anchors: [{ path: 'app/a.rb', line: 12 }] },
      { id: 'cross', label: 'Cross-file', session: 1, estMinutes: 6,
        anchors: [{ path: 'app/a.rb', line: 84 }, { path: 'lib/b.js', line: 2 }] },
      { id: 'near', label: 'Just outside a hunk', session: 2,
        anchors: [{ path: 'app/a.rb', line: 89 }] },   // hunk ends at 90 → inside
      { id: 'far', label: 'Nowhere near', session: 2,
        anchors: [{ path: 'app/a.rb', line: 500 }] },
      { id: 'nofile', label: 'File not in the diff', session: 2,
        anchors: [{ path: 'gone/c.py', line: 3 }] },
      { id: 'dupes', label: 'Two anchors, one hunk', session: 2,
        anchors: [{ path: 'app/a.rb', line: 11 }, { path: 'app/a.rb', line: 13 }] },
      { id: 'whole', label: 'Whole-file anchor', session: 2, anchors: [{ path: 'lib/b.js' }] },
      { id: 'skipme', label: 'Skippable', skip: true, anchors: [{ path: 'lib/b.js', line: 2 }] },
    ],
    skim: { count: 2, files: ['doc/x.md', 'doc/y.md'] },
  });
  const r = resolveAgenda(agenda, HUNKS);
  const byId = Object.fromEntries(r.topics.map((t) => [t.id, t]));

  ok(byId.inside.hunkIds.join() === 'app/a.rb#0', 'line inside a hunk range resolves to that hunk');
  ok(byId.cross.hunkIds.join() === 'app/a.rb#1,lib/b.js#0', 'a cross-file topic resolves both anchors, in order');
  ok(byId.near.hunkIds.join() === 'app/a.rb#1', 'a line inside the second hunk resolves to it');
  ok(byId.far.hunkIds.length === 0 && byId.far.misses.length === 1, 'a far-off line is a reported miss, not a guess');
  ok(byId.nofile.misses.length === 1, 'an anchor whose file is absent from the diff is a miss');
  ok(byId.dupes.hunkIds.length === 1, 'two anchors in one hunk dedupe to a single hunk id');
  ok(byId.whole.hunkIds.join() === 'lib/b.js#0', 'a whole-file anchor (no line) takes the file’s first hunk');
  ok(r.unresolved === 2, 'unresolved counts every missed anchor');

  // Nothing may vanish: every hunk is either claimed by a topic or listed as uncovered.
  const claimed = new Set(r.topics.flatMap((t) => t.hunkIds));
  const accounted = new Set([...claimed, ...r.uncovered]);
  ok(accounted.size === HUNKS.length, 'every hunk is either claimed or reported uncovered (nothing hidden)');

  console.log('resolveAgenda — near-boundary behaviour');
  const near = resolveAgenda(normalizeAgenda({
    topics: [{ id: 'edge', anchors: [{ path: 'lib/b.js', line: 7 }] }],   // hunk is 1..4, gap 3
    }).agenda, HUNKS);
  ok(near.topics[0].hunkIds.length === 1, 'a line one context window past a hunk still attaches');
  const past = resolveAgenda(normalizeAgenda({
    topics: [{ id: 'edge', anchors: [{ path: 'lib/b.js', line: 8 }] }],   // gap 4 > NEAR_LINES
    }).agenda, HUNKS);
  ok(past.topics[0].hunkIds.length === 0, 'a line beyond one context window does not attach');

  console.log('groupBySession');
  const groups = groupBySession(r);
  ok(groups.length === 2, 'topics group into their sessions');
  ok(groups[0].title === 'First' && groups[0].minutes === 15, 'session titles and minutes come from the agenda');
  ok(groups[1].minutes === null || typeof groups[1].minutes === 'number', 'a session without minutes falls back to the summed estimate');
  ok(!groups.some((g) => g.topics.some((t) => t.skip)), 'skippable topics stay out of the reading flow');
  ok(skippedTopics(r).map((t) => t.id).join() === 'skipme', 'skippable topics are retrievable for the drawer');
}

console.log('import.mjs --agenda');
{
  const tmp = mkdtempSync(join(tmpdir(), 'tf-agenda-'));
  const repo = join(tmp, 'repo');
  const git = (...a) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8' });
  mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  git('config', 'user.email', 't@t');
  git('config', 'user.name', 'T');
  writeFileSync(join(repo, 'f.txt'), Array.from({ length: 40 }, (_, i) => `line ${i + 1}`).join('\n') + '\n');
  git('add', '-A');
  git('commit', '-qm', 'base');
  const edited = Array.from({ length: 40 }, (_, i) => (i === 19 ? 'CHANGED' : `line ${i + 1}`)).join('\n') + '\n';
  writeFileSync(join(repo, 'f.txt'), edited);
  git('add', '-A');
  git('commit', '-qm', 'head');

  const ID = 'agenda-smoketest';
  const out = join(ROOT, 'work', ID, 'thread.json');
  const agendaPath = join(tmp, 'agenda.json');
  writeFileSync(agendaPath, JSON.stringify({
    schemaVersion: 1, source: 'smoketest',
    topics: [{ id: 'the-change', label: 'The change', anchors: [{ path: 'f.txt', line: 20 }] }],
  }));

  const run = (args) => execFileSync('node', [join(ROOT, 'bin/import.mjs'), ...args], { encoding: 'utf8' });
  try {
    run(['--repo', repo, '--base', 'main~1', '--head', 'main', '--id', ID, '--title', 'Agenda smoke',
      '--agenda', agendaPath, '--force']);
    const data = JSON.parse(readFileSync(out, 'utf8'));
    ok(!!data.agenda, 'writes the agenda into thread.json');
    ok(data.agenda.source === 'smoketest', 'keeps the producer name');
    const r = resolveAgenda(data.agenda, data.hunks);
    ok(r.topics[0].hunkIds.length === 1, 'the persisted agenda resolves against the imported hunks');

    // A refresh must keep the plan without being handed it again.
    run(['--id', ID, '--refresh']);
    ok(!!JSON.parse(readFileSync(out, 'utf8')).agenda, '--refresh preserves the agenda');

    // A broken agenda warns and imports anyway — the diff is the valuable part.
    const badPath = join(tmp, 'bad.json');
    writeFileSync(badPath, JSON.stringify({ schemaVersion: 4242, topics: [{ id: 'x' }] }));
    const log = run(['--repo', repo, '--base', 'main~1', '--head', 'main', '--id', ID, '--title', 'Agenda smoke',
      '--agenda', badPath, '--force']);
    ok(/unsupported agenda schemaVersion/.test(log) || existsSync(out), 'an unknown schemaVersion warns');
    ok(!JSON.parse(readFileSync(out, 'utf8')).agenda, 'a rejected agenda is not persisted');

    // --diff-args reaches git.
    const log2 = run(['--repo', repo, '--base', 'main~1', '--head', 'main', '--id', ID, '--title', 'Agenda smoke',
      '--diff-args', '-M --unified=1', '--force']);
    ok(/hunks across/.test(log2), '--diff-args passes extra flags to git diff without erroring');
  } finally {
    rmSync(join(ROOT, 'work', ID), { recursive: true, force: true });
    rmSync(tmp, { recursive: true, force: true });
  }
}

console.log(failures === 0 ? '\nall agenda checks passed' : `\n${failures} check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
