// Review agenda — an ordered reading plan laid over a diff.
//
// A diff sorted by file path is not a reading order. An agenda groups hunks into
// TOPICS ordered by consequence, optionally bundled into timed SESSIONS, plus a
// SKIM list of files that don't need reading line by line. TaskForge does not
// compute an agenda; it consumes one produced by whatever tool the author likes
// and handed to `import.mjs --agenda <file>`.
//
// ── Why anchors are `{ path, line }` and not `{ path, hunkIndex }`
// Hunk boundaries depend on the exact `git diff` flags used to produce the text:
// `--unified=0` splits into separate hunks what `-U3` merges into one. So a hunk
// INDEX computed by another tool against its own flags will silently misalign
// with ours. A NEW-side line number in the post-change file is flag-independent,
// so that is the anchor primitive. Producers that think in hunk indices convert
// to line numbers on their side, where the flags they used are known.
//
// ── Why resolution happens at render time
// resolveAgenda() maps anchors onto whatever hunks are loaded RIGHT NOW. The
// server can re-diff a repo live on every poll (see server/api.mjs `load(…,
// {live:true})`), which reshuffles hunk ids; resolving on read means a live
// re-diff can never leave the agenda pointing at hunks that no longer exist.
// Nothing resolved is ever persisted.

export const AGENDA_SCHEMA = 1;

// How far from a hunk an anchor line may fall and still attach to it. One
// context window (`-U3`) — a line just outside a hunk's range is almost always
// the same change seen through different diff flags.
const NEAR_LINES = 3;

const str = (v) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const num = (v) => (Number.isFinite(v) ? v : null);
const int = (v) => (Number.isInteger(v) ? v : null);

// Validate and narrow a raw agenda document to exactly the fields we render.
// Unknown keys are DROPPED rather than passed through: this whitelist is the
// firewall that keeps a producer's private vocabulary from leaking into our
// schema and quietly becoming load-bearing.
//
// Returns { ok: true, agenda } or { ok: false, error } — never throws. A bad
// agenda must degrade to a plain file-ordered review, not break it.
export function normalizeAgenda(raw) {
  if (!raw || typeof raw !== 'object') return { ok: false, error: 'agenda is not an object' };

  // Absent version = the first schema. A version we don't know is a hard stop:
  // guessing at an unknown shape is how you get a wrong reading order, which is
  // worse than no reading order.
  const version = raw.schemaVersion == null ? AGENDA_SCHEMA : raw.schemaVersion;
  if (version !== AGENDA_SCHEMA) {
    return { ok: false, error: `unsupported agenda schemaVersion ${JSON.stringify(raw.schemaVersion)} (this build reads ${AGENDA_SCHEMA})` };
  }

  const topicsRaw = Array.isArray(raw.topics) ? raw.topics : [];
  if (topicsRaw.length === 0) return { ok: false, error: 'agenda has no topics' };

  const seen = new Set();
  const topics = [];
  topicsRaw.forEach((t, i) => {
    if (!t || typeof t !== 'object') return;
    // Ids key the topic discussion thread, so they must be unique and stable.
    let id = str(t.id) || `t-${i + 1}`;
    while (seen.has(id)) id = `${id}-${i + 1}`;
    seen.add(id);
    topics.push({
      id,
      label: str(t.label) || id,
      narration: str(t.narration),
      rationale: str(t.rationale),
      estMinutes: num(t.estMinutes),
      session: int(t.session),
      skip: !!t.skip,
      anchors: (Array.isArray(t.anchors) ? t.anchors : [])
        .filter((a) => a && typeof a === 'object' && str(a.path))
        .map((a) => ({
          path: str(a.path),
          line: int(a.line),
          role: str(a.role),
          url: str(a.url),
        })),
      links: normalizeLinks(t.links),
    });
  });
  if (topics.length === 0) return { ok: false, error: 'agenda has no usable topics' };

  const sessions = (Array.isArray(raw.sessions) ? raw.sessions : [])
    .filter((s) => s && typeof s === 'object')
    .map((s, i) => ({
      number: int(s.number) ?? i + 1,
      title: str(s.title) || `Session ${int(s.number) ?? i + 1}`,
      minutes: num(s.minutes),
      notes: (Array.isArray(s.notes) ? s.notes : []).map(str).filter(Boolean),
    }));

  const skimFiles = Array.isArray(raw.skim && raw.skim.files) ? raw.skim.files.map(str).filter(Boolean) : [];

  return {
    ok: true,
    agenda: {
      schemaVersion: AGENDA_SCHEMA,
      source: str(raw.source) || 'unknown',
      generatedAt: str(raw.generatedAt),
      title: str(raw.title),
      links: normalizeLinks(raw.links),
      sessions,
      topics,
      skim: { count: int(raw.skim && raw.skim.count) ?? skimFiles.length, files: skimFiles },
    },
  };
}

function normalizeLinks(links) {
  return (Array.isArray(links) ? links : [])
    .filter((l) => l && typeof l === 'object' && str(l.url))
    .map((l) => ({ label: str(l.label) || 'link', url: str(l.url) }));
}

// Parse the stored `@@ -a,b +c,d @@` header into new-side start/count. A count
// is omitted by git when it's 1.
function newRange(hunk) {
  const m = /@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(hunk.range || hunk.diff || '');
  if (!m) return null;
  const start = parseInt(m[3], 10);
  const count = m[4] == null ? 1 : parseInt(m[4], 10);
  return { start, end: start + Math.max(count, 1) - 1 };
}

// Attach an agenda to a concrete hunk list.
//
// Returns { topics, sessions, skim, uncovered, unresolved } where each topic
// gains `hunkIds` (deduped, in first-seen order) and `misses` (anchors that
// found no hunk). `uncovered` is every hunk id no topic claimed — rendered as a
// trailing section so an agenda can never HIDE part of the diff, only reorder it.
export function resolveAgenda(agenda, hunks) {
  const byFile = new Map();
  for (const h of hunks || []) {
    if (!byFile.has(h.file)) byFile.set(h.file, []);
    byFile.get(h.file).push({ id: h.id, range: newRange(h) });
  }

  const claimed = new Set();
  let unresolved = 0;

  const topics = agenda.topics.map((t) => {
    const hunkIds = [];
    const misses = [];
    for (const a of t.anchors) {
      const id = findHunkId(byFile, a);
      if (!id) { misses.push(a); unresolved++; continue; }
      if (!hunkIds.includes(id)) hunkIds.push(id);
    }
    for (const id of hunkIds) claimed.add(id);
    return { ...t, hunkIds, misses };
  });

  const uncovered = (hunks || []).map((h) => h.id).filter((id) => !claimed.has(id));

  return { ...agenda, topics, uncovered, unresolved };
}

// An anchor resolves to the hunk whose new-side range contains its line;
// failing that, to the nearest hunk within one context window. Anything further
// is reported as a miss rather than guessed at — a confidently wrong anchor
// sends the reader to unrelated code, which is worse than an honest gap.
function findHunkId(byFile, anchor) {
  const list = byFile.get(anchor.path);
  if (!list || list.length === 0) return null;
  // A path with no line is a whole-file anchor: take its first hunk.
  if (anchor.line == null) return list[0].id;

  for (const h of list) {
    if (h.range && anchor.line >= h.range.start && anchor.line <= h.range.end) return h.id;
  }
  let best = null;
  let bestGap = Infinity;
  for (const h of list) {
    if (!h.range) continue;
    const gap = anchor.line < h.range.start ? h.range.start - anchor.line : anchor.line - h.range.end;
    if (gap < bestGap) { bestGap = gap; best = h; }
  }
  return best && bestGap <= NEAR_LINES ? best.id : null;
}

// Group resolved topics into their sessions, in agenda order. Topics with no
// session number collect under a null-numbered group so they still render.
// `skip` topics are pulled out entirely — they're the "you can skip this" pile
// and belong in the drawer, not in the reading flow.
export function groupBySession(resolved) {
  const titles = new Map(resolved.sessions.map((s) => [s.number, s]));
  const groups = [];
  const index = new Map();
  for (const t of resolved.topics) {
    if (t.skip) continue;
    const key = t.session ?? null;
    if (!index.has(key)) {
      const meta = titles.get(key);
      const group = {
        number: key,
        title: meta ? meta.title : key == null ? 'Topics' : `Session ${key}`,
        minutes: meta ? meta.minutes : null,
        notes: meta ? meta.notes : [],
        topics: [],
      };
      index.set(key, group);
      groups.push(group);
    }
    index.get(key).topics.push(t);
  }
  // Fall back to the summed estimate when the producer gave no session minutes.
  for (const g of groups) {
    if (g.minutes == null) {
      const sum = g.topics.reduce((n, t) => n + (t.estMinutes || 0), 0);
      g.minutes = sum > 0 ? sum : null;
    }
  }
  return groups;
}

// Topics the producer flagged as skippable — surfaced in the drawer.
export function skippedTopics(resolved) {
  return resolved.topics.filter((t) => t.skip);
}
