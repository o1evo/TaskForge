import React, { useState } from 'react';
import HunkView, { Discussion } from './HunkView.jsx';
import Markdown from './Markdown.jsx';
import { groupBySession, skippedTopics } from '../agenda.js';

// The Code Review tab in AGENDA order: hunks grouped into topics ordered by
// consequence, topics grouped into timed sessions, with the low-signal pile
// (skippable topics + skim files) folded into a drawer.
//
// Two invariants:
//  1. Nothing is hidden. Hunks no topic claimed render in a trailing "not in the
//     reading plan" section, so an agenda can only REORDER the diff, never
//     shrink it. If a producer forgets half the diff, you still see it.
//  2. Thread keys are unchanged. Per-hunk, per-line and per-finding threads are
//     keyed by hunk/annotation id, which don't depend on presentation order — so
//     switching between Agenda and Files view never moves a conversation. The one
//     new key is `agenda:<topicId>` for the topic-level discussion.

export function topicDomId(id) {
  return 'topic-' + String(id || '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

export default function AgendaView({ agenda, hunks, threads, onSend, onDelete, onDeleteThread }) {
  const hunkById = new Map(hunks.map((h) => [h.id, h]));
  const sessions = groupBySession(agenda);
  const skipped = skippedTopics(agenda);
  const uncovered = agenda.uncovered.map((id) => hunkById.get(id)).filter(Boolean);

  const planned = agenda.topics.filter((t) => !t.skip).length;
  const minutes = agenda.topics.filter((t) => !t.skip).reduce((n, t) => n + (t.estMinutes || 0), 0);

  return (
    <div className="agenda">
      <header className="ag-head">
        <div className="ag-head-main">
          <h2>Reading plan</h2>
          <span className="ag-head-stats">
            {planned} topic{planned === 1 ? '' : 's'}
            {sessions.length > 1 && ` · ${sessions.length} sessions`}
            {minutes > 0 && ` · ~${minutes} min`}
          </span>
        </div>
        <div className="ag-head-meta">
          {agenda.links.map((l) => (
            <a key={l.url} className="ag-link" href={l.url} target="_blank" rel="noreferrer">{l.label} ↗</a>
          ))}
          <span className="ag-source" title={agenda.generatedAt ? `generated ${agenda.generatedAt}` : undefined}>
            via {agenda.source}
          </span>
        </div>
        {agenda.unresolved > 0 && (
          <div className="ag-warn">
            {agenda.unresolved} anchor{agenda.unresolved === 1 ? '' : 's'} didn’t match a hunk in this diff — the
            plan may have been built against different refs. Affected topics still render; their unmatched
            spots are marked.
          </div>
        )}
      </header>

      {sessions.map((s) => (
        <section key={String(s.number)} className="ag-session">
          <div className="ag-session-head">
            <span className="ag-session-title">{s.title}</span>
            {s.minutes > 0 && <span className="ag-session-min">~{s.minutes} min</span>}
            <span className="ag-session-count">{s.topics.length} topic{s.topics.length === 1 ? '' : 's'}</span>
          </div>
          {s.notes.length > 0 && (
            <ul className="ag-session-notes">
              {s.notes.map((n, i) => <li key={i}>{n}</li>)}
            </ul>
          )}
          {s.topics.map((t) => (
            <Topic key={t.id} topic={t} hunkById={hunkById} threads={threads}
              onSend={onSend} onDelete={onDelete} onDeleteThread={onDeleteThread} />
          ))}
        </section>
      ))}

      {(skipped.length > 0 || agenda.skim.files.length > 0) && (
        <Drawer skipped={skipped} skim={agenda.skim} hunkById={hunkById} threads={threads}
          onSend={onSend} onDelete={onDelete} onDeleteThread={onDeleteThread} />
      )}

      {uncovered.length > 0 && (
        <Uncovered hunks={uncovered} threads={threads}
          onSend={onSend} onDelete={onDelete} onDeleteThread={onDeleteThread} />
      )}
    </div>
  );
}

function Topic({ topic, hunkById, threads, onSend, onDelete, onDeleteThread }) {
  const target = `agenda:${topic.id}`;
  const hunks = topic.hunkIds.map((id) => hunkById.get(id)).filter(Boolean);
  const findings = hunks.reduce((n, h) => n + ((h.annotations && h.annotations.length) || 0), 0);
  // A topic that spans files is the whole point of the format — name them up top
  // so the reader knows the shape of the jump before scrolling.
  const files = [...new Set(hunks.map((h) => h.file))];

  return (
    <section className="ag-topic" id={topicDomId(topic.id)}>
      <div className="ag-topic-head">
        <h3 className="ag-topic-label">{topic.label}</h3>
        <div className="ag-topic-badges">
          {topic.estMinutes > 0 && <span className="ag-badge">~{topic.estMinutes} min</span>}
          {files.length > 1 && <span className="ag-badge ag-badge-cross">{files.length} files</span>}
          {findings > 0 && <span className="ag-badge ag-badge-find">{findings} finding{findings === 1 ? '' : 's'}</span>}
        </div>
      </div>

      {files.length > 0 && (
        <div className="ag-topic-files">
          {files.map((f) => <span key={f} className="ag-file-chip" title={f}>{f.split('/').pop()}</span>)}
        </div>
      )}

      {topic.narration && <div className="ag-narration"><Markdown text={topic.narration} /></div>}
      {topic.rationale && (
        <div className="ag-rationale"><span className="ag-rationale-tag">why here</span> {topic.rationale}</div>
      )}
      {topic.links.length > 0 && (
        <div className="ag-topic-links">
          {topic.links.map((l) => <a key={l.url} href={l.url} target="_blank" rel="noreferrer">{l.label} ↗</a>)}
        </div>
      )}

      {hunks.map((h) => (
        <div key={h.id} className="ag-hunk">
          <div className="ag-hunk-file" title={h.file}>{h.file}</div>
          <HunkView hunk={h} threads={threads} onSend={onSend} onDelete={onDelete} onDeleteThread={onDeleteThread} />
        </div>
      ))}

      {topic.misses.length > 0 && (
        <div className="ag-miss">
          {topic.misses.length} anchor{topic.misses.length === 1 ? '' : 's'} in this topic didn’t match a hunk:
          {' '}{topic.misses.map((m) => `${m.path}${m.line != null ? `:${m.line}` : ''}`).join(', ')}
        </div>
      )}
      {hunks.length === 0 && (
        <div className="ag-miss">No hunk in this diff matched this topic’s anchors.</div>
      )}

      <Discussion label="Topic discussion" target={target} messages={threads[target] || []}
        onSend={(t) => onSend(target, t)} onDelete={onDelete && ((mid) => onDelete(target, mid))}
        startOpenIfPending />
    </section>
  );
}

// The low-signal pile: topics the producer marked skippable, plus files it judged
// skimmable. Collapsed by default — that collapse is most of the value on a large
// change, where a flat file list buries the ten hunks that matter under seventy
// that don't. Still one click away, never dropped.
function Drawer({ skipped, skim, hunkById, threads, onSend, onDelete, onDeleteThread }) {
  const [open, setOpen] = useState(false);
  const n = skipped.length + skim.count;
  return (
    <section className="ag-drawer">
      <button className="ag-drawer-toggle" onClick={() => setOpen((v) => !v)}>
        {open ? '▾' : '▸'} Skim / skip ({n})
        <span className="ag-drawer-hint">
          {skipped.length > 0 && `${skipped.length} skippable topic${skipped.length === 1 ? '' : 's'}`}
          {skipped.length > 0 && skim.count > 0 && ' · '}
          {skim.count > 0 && `${skim.count} skim file${skim.count === 1 ? '' : 's'}`}
        </span>
      </button>
      {open && (
        <div className="ag-drawer-body">
          {skim.files.length > 0 && (
            <div className="ag-skim">
              <div className="ag-skim-head">Skim — no line-by-line read needed</div>
              <ul className="ag-skim-list">
                {skim.files.map((f) => <li key={f} title={f}>{f}</li>)}
              </ul>
            </div>
          )}
          {skipped.map((t) => (
            <Topic key={t.id} topic={t} hunkById={hunkById} threads={threads}
              onSend={onSend} onDelete={onDelete} onDeleteThread={onDeleteThread} />
          ))}
        </div>
      )}
    </section>
  );
}

// Hunks no topic claimed. Rendering these is what makes the agenda safe to trust:
// a plan that silently omitted a hunk would be worse than no plan at all.
function Uncovered({ hunks, threads, onSend, onDelete, onDeleteThread }) {
  const [open, setOpen] = useState(false);
  const byFile = new Map();
  for (const h of hunks) {
    if (!byFile.has(h.file)) byFile.set(h.file, []);
    byFile.get(h.file).push(h);
  }
  const findings = hunks.reduce((n, h) => n + ((h.annotations && h.annotations.length) || 0), 0);
  return (
    <section className="ag-uncovered">
      <button className="ag-drawer-toggle" onClick={() => setOpen((v) => !v)}>
        {open ? '▾' : '▸'} Not in the reading plan ({hunks.length} hunk{hunks.length === 1 ? '' : 's'} across {byFile.size} file{byFile.size === 1 ? '' : 's'})
        {findings > 0 && <span className="ag-badge ag-badge-find">{findings} finding{findings === 1 ? '' : 's'}</span>}
      </button>
      {open && (
        <div className="ag-drawer-body">
          {[...byFile.entries()].map(([file, fileHunks]) => (
            <div key={file} className="ag-hunk">
              <div className="ag-hunk-file" title={file}>{file}</div>
              {fileHunks.map((h) => (
                <HunkView key={h.id} hunk={h} threads={threads} onSend={onSend} onDelete={onDelete} onDeleteThread={onDeleteThread} />
              ))}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
