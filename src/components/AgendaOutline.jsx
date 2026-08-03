import React from 'react';
import { groupBySession } from '../agenda.js';
import { topicDomId } from './AgendaView.jsx';

// Sidebar for the Code Review tab in agenda mode: sessions → topics, with each
// topic's estimate and finding count. The counterpart to FileTree, which answers
// "what changed"; this answers "what do I read, in what order, and how long does
// it take". Pure derivation from the resolved agenda — no writes.
export default function AgendaOutline({ agenda, hunks, onJump, onClose, mode, onMode }) {
  const hunkById = new Map(hunks.map((h) => [h.id, h]));
  const sessions = groupBySession(agenda);
  const findingsOf = (t) =>
    t.hunkIds.reduce((n, id) => {
      const h = hunkById.get(id);
      return n + ((h && h.annotations && h.annotations.length) || 0);
    }, 0);

  return (
    <aside className="review-sidebar agenda-outline" data-taskforge-ui>
      {onClose && (
        <button className="rs-collapse" onClick={onClose} title="hide the outline">⟨ hide</button>
      )}

      <div className="ao-modes" role="group" aria-label="Review ordering">
        <button className={mode === 'agenda' ? 'active' : ''} onClick={() => onMode('agenda')}
          title="read in the plan's order, by consequence">Agenda</button>
        <button className={mode === 'files' ? 'active' : ''} onClick={() => onMode('files')}
          title="read in diff order, by file path">Files</button>
      </div>

      <div className="ft-head">
        <span>Plan</span>
        <span className="ft-count">{agenda.topics.filter((t) => !t.skip).length}</span>
      </div>

      {sessions.map((s) => (
        <div key={String(s.number)} className="ao-session">
          <div className="ao-session-head">
            <span className="ao-session-title">{s.title}</span>
            {s.minutes > 0 && <span className="ao-session-min">{s.minutes}m</span>}
          </div>
          {s.topics.map((t, i) => {
            const findings = findingsOf(t);
            return (
              <button key={t.id} className="ao-topic" onClick={() => onJump(topicDomId(t.id))} title={t.label}>
                <span className="ao-num">{i + 1}</span>
                <span className="ao-label">{t.label}</span>
                {findings > 0 && <span className="ft-badge" title={`${findings} finding(s)`}>{findings}</span>}
                {t.estMinutes > 0 && <span className="ao-min">{t.estMinutes}m</span>}
              </button>
            );
          })}
        </div>
      ))}

      {(agenda.skim.count > 0 || agenda.topics.some((t) => t.skip)) && (
        <div className="ao-foot">
          {agenda.topics.filter((t) => t.skip).length} skippable · {agenda.skim.count} skim
        </div>
      )}
      {agenda.uncovered.length > 0 && (
        <div className="ao-foot ao-foot-warn">{agenda.uncovered.length} hunk(s) not in the plan</div>
      )}
    </aside>
  );
}
