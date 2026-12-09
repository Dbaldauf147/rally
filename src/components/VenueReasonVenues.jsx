import { useMemo, useState } from 'react';
import { VENUE_STATUSES } from '../lib/weddingVenues';
import { formatReasons } from '../lib/venueNoFit';
import styles from './WeddingPage.module.css';
import vs from './WeddingVenues.module.css';

/* Opened by double-clicking a reason's count in the "Why isn't … a fit?"
   pop-up: the venues behind that number, each ticked, with one status to set
   on the ticked ones. `venueIds` is the list as it was when this opened, so a
   venue whose status moves off "Not a fit" stays on screen (showing its new
   status) instead of vanishing from under you. */
export function VenueReasonVenues({ reason, venueIds, venues, onSetStatus, onClose }) {
  const byId = useMemo(() => new Map((venues || []).map((v) => [v.id, v])), [venues]);
  const rows = venueIds.map((id) => byId.get(id)).filter(Boolean);
  const [picked, setPicked] = useState(() => new Set(venueIds));
  const [status, setStatus] = useState('Researching');
  const [done, setDone] = useState('');
  const ticked = rows.filter((v) => picked.has(v.id));
  const allTicked = rows.length > 0 && ticked.length === rows.length;

  const toggle = (id) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const apply = async () => {
    if (!ticked.length) return;
    const changed = await onSetStatus(ticked.map((v) => v.id), status);
    setDone(changed ? `Set ${changed} venue${changed === 1 ? '' : 's'} to “${status}”.` : `Nothing to change — they’re already “${status}”.`);
  };

  return (
    <div
      className={`${styles.modalOverlay} ${vs.noFitOverlay} ${vs.reasonVenuesOverlay}`}
      onClick={(e) => { e.stopPropagation(); onClose(); }}
    >
      <div
        className={`${styles.modal} ${vs.noFitModal}`}
        role="dialog"
        aria-modal="true"
        aria-label={`Venues with “${formatReasons([reason])}”`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className={styles.modalHeader}>
          <h2 className={styles.modalTitle}>“{formatReasons([reason])}” — {rows.length} venue{rows.length === 1 ? '' : 's'}</h2>
          <button className={styles.modalClose} type="button" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className={styles.modalBody}>
          {rows.length > 1 && (
            <label className={`${vs.noFitOption} ${vs.reasonVenuesAll}`}>
              <input
                type="checkbox"
                checked={allTicked}
                ref={(el) => { if (el) el.indeterminate = ticked.length > 0 && !allTicked; }}
                onChange={() => setPicked(allTicked ? new Set() : new Set(rows.map((v) => v.id)))}
              />
              <span>All</span>
            </label>
          )}
          <div className={vs.noFitList}>
            {rows.map((v) => (
              <label key={v.id} className={`${vs.noFitOption} ${vs.reasonVenueRow}`}>
                <input type="checkbox" checked={picked.has(v.id)} onChange={() => toggle(v.id)} aria-label={v.name} />
                <span className={vs.reasonVenueText}>
                  <span className={vs.reasonVenueName}>{v.name || 'Unnamed venue'}</span>
                  <span className={vs.reasonVenueMeta}>
                    {[v.location, v.status !== 'Not a fit' ? v.status : formatReasons(v.noFitReasons)].filter(Boolean).join(' · ')}
                  </span>
                </span>
              </label>
            ))}
            {rows.length === 0 && <p className={styles.modalHint}>No venues have this reason any more.</p>}
          </div>
          {done && <p className={vs.reasonVenuesDone} role="status">{done}</p>}
        </div>
        <div className={styles.modalFooter}>
          <span className={`${styles.modalCount} ${vs.reasonVenuesNowrap}`}>{ticked.length} ticked</span>
          <select className={`${styles.contactInput} ${vs.reasonVenuesSelect}`} value={status} onChange={(e) => setStatus(e.target.value)} aria-label="New status">
            {VENUE_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
          <button className={`${styles.modalPrimary} ${vs.reasonVenuesNowrap}`} type="button" onClick={apply} disabled={!ticked.length}>Set status</button>
        </div>
      </div>
    </div>
  );
}
