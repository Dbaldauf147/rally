// PTO for other apps: the entries on the PTO page (users/<uid>.pto.entries),
// as plain date ranges. Prep Day pulls these so a Rally PTO day turns its
// habits' "PTO mode" on (and fires its PTO-day habit reminders) without the
// days being typed in twice.
//
// Pure, so it can be tested; api/pto-export.js does the reading.

import { summarizePtoYear } from './ptoSummary.js';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const day = (v) => String(v ?? '').slice(0, 10);

function addDays(iso, n) {
  const [y, m, d] = iso.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

// The weekday after `iso` (Fri → Mon): a gap that is only a weekend still
// belongs to the same time off.
function nextWeekday(iso) {
  let next = addDays(iso, 1);
  for (;;) {
    const wd = new Date(`${next}T00:00:00Z`).getUTCDay();
    if (wd !== 0 && wd !== 6) return next;
    next = addDays(next, 1);
  }
}

/* Ranges, oldest first: [{ id, start, end, label }].

   - Entries ending before `from` are left out, so a consumer that backfills
     past days can't be handed years of history.
   - Part days (`days` under 1 on a one-day entry) are left out: a half day off
     is still a working day.
   - The Google import writes a row per weekday, so back-to-back rows — next
     day, or Monday after a Friday — become one range, weekend included. Names
     don't have to match: a trip whose days were renamed one by one is still
     one stretch away. */
export function ptoRanges(pto, from = '') {
  const entries = Array.isArray(pto?.entries) ? pto.entries : [];
  const rows = [];
  for (const e of entries) {
    let start = day(e?.start);
    let end = day(e?.end || e?.start);
    if (!DAY_RE.test(start)) continue;
    if (!DAY_RE.test(end)) end = start;
    if (end < start) [start, end] = [end, start];
    const days = Number(e?.days);
    if (start === end && Number.isFinite(days) && days > 0 && days < 1) continue;
    if (from && end < from) continue;
    rows.push({ start, end, label: String(e?.rallyName || e?.label || '').trim() });
  }
  rows.sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));

  const out = [];
  for (const r of rows) {
    const prev = out[out.length - 1];
    if (prev && (r.start <= prev.end || r.start <= nextWeekday(prev.end))) {
      if (r.end > prev.end) prev.end = r.end;
      if (!prev.label && r.label) prev.label = r.label;
      continue;
    }
    out.push({ ...r });
  }
  return out.map((r) => ({ id: `rally_${r.start}_${r.end}`, ...r }));
}

/* One year's totals as of `today` (YYYY-MM-DD), for Prep Day's Goals page:
   the PTO page's own numbers, without the trips. Null when that year has no
   allowance to measure against. `onPace` is the page's "should have taken". */
export function ptoYear(pto, today) {
  const year = Number(today.slice(0, 4));
  const s = summarizePtoYear(pto, year, today);
  if (!(s.total > 0)) return null;
  const saved = pto.years.find((y) => Number(y?.year) === year);
  const at = (v, fallback) => Date.parse(DAY_RE.test(v) ? v : fallback);
  const start = at(saved.start, `${year}-01-01`);
  const end = at(saved.end, `${year}-12-31`);
  const share = end >= start ? (Date.parse(today) - start) / (end - start + 86400000) : 0;
  return {
    year,
    total: s.total,
    taken: s.taken,
    scheduled: s.scheduled,
    left: s.left,
    backup: s.eoyBackup,
    onPace: Math.round(Math.min(1, Math.max(0, share)) * s.total),
  };
}
