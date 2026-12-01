// Restore points for the wedding — the guest lists and, alongside them,
// everything else on the Wedding tab (venues, checklist, timeline, budget,
// calendar, settings…). The rules, kept apart from the endpoint
// (api/wedding-backup.js) so they can be tested without Firestore.
import { createHash } from 'node:crypto';
import { weddingFieldsOf } from '../src/lib/weddingSpaceCore.js';

export const HOUR = 60 * 60 * 1000;
export const DAY = 24 * HOUR;

const list = (v) => (Array.isArray(v) ? v : []);

// The guest lists travel as `main` and `v2`; these are left out of `rest`,
// as is how the guests are stored (not something to restore).
const GUEST_FIELDS = new Set(['weddingContacts', 'weddingContactsV2', 'weddingGuestStore']);

/* Everything on the Wedding tab but the guest lists, from a wedding (or user)
   document: the part of a restore point beside the guests. */
export function restOf(data) {
  const out = {};
  for (const [k, v] of Object.entries(weddingFieldsOf(data))) if (!GUEST_FIELDS.has(k)) out[k] = v;
  return out;
}

// Key order doesn't change what's saved.
const stable = (v) => {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') {
    if (typeof v.toMillis === 'function') return `T${v.toMillis()}`;
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v ?? null);
};

// Two copies with the same fingerprint hold the same wedding, so the second
// one isn't worth keeping. Without `rest`, the same as it always was.
export function fingerprint(main, v2, rest) {
  const parts = [list(main), list(v2)];
  const h = createHash('sha1').update(JSON.stringify(parts));
  if (rest && Object.keys(rest).length) h.update(stable(rest));
  return h.digest('hex');
}

/* Whether to take a restore point now.

   reason 'open'  — the guest list was opened in a browser. At most one an
                    hour, so a restore point from before each sitting without
                    one per page load.
   reason 'daily' — the cron.
   Anything else ('before-restore') is always taken when the list changed.

   Never when there is nothing to save, and never a second copy of what the
   newest restore point already holds. */
export function shouldSnapshot({ main, v2, rest, reason, latest, now = Date.now() }) {
  if (!list(main).length && !list(v2).length && !Object.keys(rest || {}).length) return false;
  if (!latest) return true;
  if (latest.fingerprint === fingerprint(main, v2, rest)) return false;
  if (reason === 'open' && now - latest.at < HOUR) return false;
  return true;
}

/* Which restore points to delete: everything from the last two days is kept,
   then the last one of each day for sixty days, then the last one of each
   month for good. Returns ids. */
export function planPrune(backups, now = Date.now()) {
  const sorted = [...backups].sort((a, b) => b.at - a.at);
  const seen = new Set();
  const drop = [];
  for (const b of sorted) {
    const age = now - b.at;
    if (age <= 2 * DAY) continue;
    const iso = new Date(b.at).toISOString();
    const bucket = age <= 60 * DAY ? iso.slice(0, 10) : iso.slice(0, 7);
    if (seen.has(bucket)) drop.push(b.id);
    else seen.add(bucket);
  }
  return drop;
}

export const backupSummary = (id, d = {}) => ({
  id,
  at: d.at || 0,
  reason: d.reason || '',
  mainCount: d.mainCount ?? list(d.main).length,
  v2Count: d.v2Count ?? list(d.v2).length,
  // What else it holds: the names of the parts of the wedding saved with it
  // (none, on a restore point from before those were kept), and how many venues.
  parts: Array.isArray(d.parts) ? d.parts : Object.keys(d.rest || {}),
  venueCount: d.venueCount ?? list(d.rest?.weddingVenues).length,
});

/* A restore point as one file to download: what it holds, as the wedding
   document would hold it. */
export function backupFile({ at, reason, main, v2, rest, title = 'Wedding' }) {
  return {
    kind: 'rally-wedding-backup',
    version: 1,
    title,
    savedAt: new Date(at || Date.now()).toISOString(),
    reason: reason || 'download',
    wedding: { ...(rest || {}), weddingContacts: list(main), weddingContactsV2: list(v2) },
  };
}

export const WEEK = 7 * DAY;

/* Whether the daily run should email the owner a copy: never emailed, or a
   week since the last one — and only when the wedding changed since that
   copy, so a quiet week sends nothing. */
export function emailDue({ meta, fingerprint: fp, now = Date.now() }) {
  if (!meta?.emailedAt) return true;
  if (now - meta.emailedAt < WEEK) return false;
  return meta.emailedFingerprint !== fp;
}

const escHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const PART_NAMES = {
  weddingVenues: 'Venues', weddingChecklist: 'Checklist', weddingTimeline: 'Timeline', weddingBudgetPlan: 'Budget',
  weddingCalendar: 'Calendar', weddingVenueAreas: 'Locations', weddingDreamVenue: 'Dream venue',
  weddingVenueReply: 'Outreach email', weddingVenueQuestions: 'Tour questions',
};

/* The email a copy goes out in: what's in it, and what to do with it. The
   file itself is the attachment (backupFile). */
export function backupEmail(file, { why = 'weekly' } = {}) {
  const w = file.wedding || {};
  const day = file.savedAt.slice(0, 10);
  const guests = list(w.weddingContacts).length;
  const named = Object.keys(PART_NAMES).filter((k) => k in w).map((k) => PART_NAMES[k]);
  const venues = list(w.weddingVenues).length;
  const subject = `Rally wedding backup · ${day} · ${guests} guest${guests === 1 ? '' : 's'}${venues ? `, ${venues} venue${venues === 1 ? '' : 's'}` : ''}`;
  const html = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:560px;margin:0 auto;padding:1.5rem;color:#1f2937;">
      <h1 style="font-size:1.3rem;color:#4f46e5;margin:0 0 0.75rem;">Rally · wedding backup</h1>
      <p style="margin:0 0 1rem;">${why === 'asked' ? 'The copy you asked for' : 'This week’s copy'} of the whole wedding, as of ${escHtml(new Date(file.savedAt).toUTCString())}, is attached as <strong>${escHtml(`wedding-backup-${day}.json`)}</strong>.</p>
      <ul style="margin:0 0 1rem;padding-left:1.2rem;">
        <li>Guest list: ${guests} guest${guests === 1 ? '' : 's'}</li>
        ${venues ? `<li>Venues: ${venues}</li>` : ''}
        ${named.length ? `<li>Also: ${escHtml(named.join(', '))}, and the settings</li>` : ''}
      </ul>
      <p style="margin:0 0 1rem;color:#525252;font-size:0.9rem;">Keep this email: the attachment is a full copy that lives outside Rally. Restore points inside Rally (Wedding → Guest List → Restore points) can put any part back; if Rally itself ever lost them, this file has everything needed to rebuild the wedding.</p>
      <p style="color:#9ca3af;font-size:0.75rem;margin-top:1.5rem;">${why === 'asked' ? 'Sent because you pressed “Email me a copy”.' : 'Sent at most once a week, and only when something changed.'}</p>
    </div>`;
  return { subject, html, filename: `wedding-backup-${day}.json` };
}
