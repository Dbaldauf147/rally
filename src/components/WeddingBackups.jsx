import { useCallback, useEffect, useState } from 'react';
import { callBackupApi } from '../lib/weddingBackupApi';
import styles from './WeddingPage.module.css';

/* Restore points for the wedding (api/wedding-backup.js): the guest list and
   everything else on the Wedding tab — venues, checklist, timeline, budget,
   calendar, locations, the dream venue, the outreach email, tour questions
   and the settings.

   The copies are kept on the server where no page can overwrite them: one
   from before each sitting (taken when the guest list opens, hourly at most)
   and one a day. Restoring puts a copy's guests — or everything else — back
   in place of what's there now, and copies that first, so a restore can
   itself be undone from here. Any copy, or the wedding as it is now, can be
   downloaded as a file to keep somewhere else. */

// What each part of the wedding is called, for "also holds: …".
const PART_NAMES = {
  weddingVenues: 'venues', weddingChecklist: 'checklist', weddingTimeline: 'timeline', weddingBudgetPlan: 'budget',
  weddingCalendar: 'calendar', weddingVenueAreas: 'locations', weddingDreamVenue: 'dream venue',
  weddingVenueReply: 'outreach email', weddingVenueQuestions: 'tour questions',
};
const partsLabel = (parts) => {
  const named = [...new Set((parts || []).map((p) => PART_NAMES[p]).filter(Boolean))];
  const settings = (parts || []).some((p) => !PART_NAMES[p]);
  return [...named, ...(settings ? ['settings'] : [])].join(', ');
};

function saveFile(filename, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const REASONS = {
  open: 'When the guest list was opened',
  daily: 'Daily copy',
  'before-restore': 'Before a restore',
};

const fmtWhen = (ms) => new Date(ms).toLocaleString(undefined, {
  weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
});

export function WeddingBackups({ user, listName, currentCount, perGuest, onClose }) {
  // 'main' | 'v2' — which list this dialog restores.
  const countKey = listName === 'v2' ? 'v2Count' : 'mainCount';
  const [backups, setBackups] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [done, setDone] = useState('');

  const load = useCallback(async () => {
    try {
      setBackups((await callBackupApi(user, { action: 'list' })).backups || []);
    } catch (err) {
      setError(`Couldn’t load the restore points: ${err.message}`);
      setBackups([]);
    }
  }, [user]);
  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const restore = async (b) => {
    const n = b[countKey];
    if (!confirm(`Put back the ${n} guest${n === 1 ? '' : 's'} from ${fmtWhen(b.at)}?\n\nThis replaces the ${currentCount} on the list now. The list as it is now is saved as a restore point first, so you can undo this.`)) return;
    setBusy(b.id);
    setError('');
    setDone('');
    try {
      const { restored } = await callBackupApi(user, { action: 'restore', id: b.id, list: listName });
      setDone(`Restored ${restored} guest${restored === 1 ? '' : 's'} from ${fmtWhen(b.at)}.`);
      await load();
    } catch (err) {
      setError(`Couldn’t restore: ${err.message}`);
    } finally {
      setBusy('');
    }
  };

  const restoreRest = async (b) => {
    if (!confirm(`Put back everything else on the Wedding tab from ${fmtWhen(b.at)} — ${partsLabel(b.parts)}?\n\nThe guest list isn't touched. What's there now is saved as a restore point first, so you can undo this.`)) return;
    setBusy(`${b.id}:rest`);
    setError('');
    setDone('');
    try {
      await callBackupApi(user, { action: 'restoreRest', id: b.id });
      setDone(`Put back ${partsLabel(b.parts)} from ${fmtWhen(b.at)}.`);
      await load();
    } catch (err) {
      setError(`Couldn’t restore: ${err.message}`);
    } finally {
      setBusy('');
    }
  };

  // With no restore point, the wedding as it is now.
  const download = async (b) => {
    setBusy(b ? `${b.id}:dl` : 'now:dl');
    setError('');
    try {
      const { filename, json } = await callBackupApi(user, { action: 'download', ...(b ? { id: b.id } : {}) });
      saveFile(filename, json);
      setDone(`Downloaded ${filename}.`);
    } catch (err) {
      setError(`Couldn’t download: ${err.message}`);
    } finally {
      setBusy('');
    }
  };

  // The wedding as it is now, emailed as the same file to your own address.
  const emailCopy = async () => {
    setBusy('now:mail');
    setError('');
    setDone('');
    try {
      const { to } = await callBackupApi(user, { action: 'email' });
      setDone(`Emailed a copy of the whole wedding to ${to}.`);
    } catch (err) {
      setError(`Couldn’t email it: ${err.message}`);
    } finally {
      setBusy('');
    }
  };

  const usable = (backups || []).filter((b) => b[countKey] > 0 || (b.parts || []).length > 0);

  return (
    <div className={styles.modalOverlay} onClick={onClose}>
      <div className={`${styles.modal} ${styles.backupModal}`} role="dialog" aria-label="Wedding restore points" onClick={(e) => e.stopPropagation()}>
        <div className={styles.modalHeader}>
          <h2 className={styles.modalTitle}>Restore points{listName === 'v2' ? ' · Second version' : ''}</h2>
          <button className={styles.modalClose} type="button" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className={styles.modalBody}>
          <p className={styles.modalHint}>
            Copies of the whole wedding — the guest list and everything else on the Wedding tab — kept apart
            from it: one from before each time you open this page (hourly at most) and one a day. Older ones thin
            out to one a day, then one a month.
          </p>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.5rem', margin: '0 0 0.75rem' }}>
            <button type="button" className={styles.toolButton} disabled={!!busy} onClick={() => download(null)} data-testid="backup-download-now">
              {busy === 'now:dl' ? 'Preparing…' : '⬇ Download everything now'}
            </button>
            <button type="button" className={styles.toolButton} disabled={!!busy} onClick={emailCopy} data-testid="backup-email-now">
              {busy === 'now:mail' ? 'Sending…' : '✉ Email me a copy'}
            </button>
            <span className={styles.modalHint} style={{ margin: 0 }}>
              A file of the whole wedding as it is now, to keep outside Rally. A copy is also emailed to the owner each
              week the wedding changes.
            </span>
          </div>
          <p className={styles.modalHint}>
            {perGuest
              ? 'Storage: each guest is saved as their own record, so a save can only touch the guests it changes.'
              : 'Storage: the list is saved as a single record. It moves to one record per guest by itself once the database rules for that are published.'}
          </p>
          {error && <p className={styles.saveError} role="alert">{error}</p>}
          {done && <p className={styles.categoryTabHint} role="status">{done}</p>}
          {backups === null && <p className={styles.modalHint}>Loading…</p>}
          {backups !== null && !usable.length && !error && (
            <p className={styles.modalHint}>No restore points yet. The first one is taken when the guest list opens.</p>
          )}
          {usable.length > 0 && (
            <ul className={styles.backupList}>
              {usable.map((b) => (
                <li key={b.id} className={styles.backupRow} data-testid="backup-row">
                  <div>
                    <div className={styles.backupWhen}>{fmtWhen(b.at)}</div>
                    <div className={styles.backupMeta}>
                      {b[countKey]} guest{b[countKey] === 1 ? '' : 's'} · {REASONS[b.reason] || 'Copy'}
                    </div>
                    {(b.parts || []).length > 0 && (
                      <div className={styles.backupMeta}>Also: {partsLabel(b.parts)}{b.venueCount ? ` (${b.venueCount} venue${b.venueCount === 1 ? '' : 's'})` : ''}</div>
                    )}
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', justifyContent: 'flex-end' }}>
                    {b[countKey] > 0 && (
                      <button
                        type="button"
                        className={styles.toolButton}
                        disabled={!!busy}
                        onClick={() => restore(b)}
                        title="Put this copy's guest list back"
                      >{busy === b.id ? 'Restoring…' : 'Restore guests'}</button>
                    )}
                    {(b.parts || []).length > 0 && (
                      <button
                        type="button"
                        className={styles.toolButton}
                        disabled={!!busy}
                        onClick={() => restoreRest(b)}
                        title="Put back everything else this copy holds — the guest list isn't touched"
                        data-testid="backup-restore-rest"
                      >{busy === `${b.id}:rest` ? 'Restoring…' : 'Restore the rest'}</button>
                    )}
                    <button
                      type="button"
                      className={styles.toolButton}
                      disabled={!!busy}
                      onClick={() => download(b)}
                      title="Save this copy as a file"
                    >{busy === `${b.id}:dl` ? '…' : '⬇'}</button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
