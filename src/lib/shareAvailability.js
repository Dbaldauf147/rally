// Sharing your availability: the days in the coming stretch your Rally
// calendar has nothing on — Rally events and the Google Calendar events it
// shows alongside them — written as a list someone can read in a text.
//
//   I'm free on these days:
//   Fri, Dec 4
//   Sat, Dec 5
//   …
//
// The picking itself is lib/dateSuggest.js (busyDays + suggestDates); this
// file is the stretch you choose ("the next 2 weeks") and the words that go
// out. Pure: days are 'YYYY-MM-DD' strings throughout.

import { addDays, fromYmd } from './dateSuggest';

export const PERIODS = [
  { key: '1w', label: '1 week', days: 7 },
  { key: '2w', label: '2 weeks', days: 14 },
  { key: '1m', label: '1 month', months: 1 },
  { key: '2m', label: '2 months', months: 2 },
  { key: '3m', label: '3 months', months: 3 },
];

/** The stretch a period covers, starting on `start`, inclusive both ends. */
export function periodRange(key, start) {
  const p = PERIODS.find((x) => x.key === key);
  const first = fromYmd(start);
  if (!p || !first) return null;
  if (p.days) return { from: start, to: addDays(start, p.days - 1) };
  // A month from Jan 31 is Feb 28/29, not Mar 3.
  const y = first.getFullYear();
  const m = first.getMonth() + p.months;
  const lastOfTarget = new Date(y, m + 1, 0).getDate();
  const end = new Date(y, m, Math.min(first.getDate(), lastOfTarget));
  const pad = (n) => String(n).padStart(2, '0');
  const endYmd = `${end.getFullYear()}-${pad(end.getMonth() + 1)}-${pad(end.getDate())}`;
  return { from: start, to: addDays(endYmd, -1) };
}

/** "Fri, Dec 4", with the year when it isn't `thisYear`. */
export function dayLine(ymd, thisYear) {
  const d = fromYmd(ymd);
  if (!d) return '';
  return d.toLocaleDateString('en-US', {
    weekday: 'short', month: 'short', day: 'numeric',
    ...(thisYear && d.getFullYear() !== Number(thisYear) ? { year: 'numeric' } : {}),
  });
}

/**
 * The text that gets shared. `dates` are the free days, earliest first;
 * `today` decides whether years need writing out.
 */
export function availabilityMessage({ dates, today }) {
  const thisYear = String(today || '').slice(0, 4);
  if (!dates || dates.length === 0) return "I'm booked up — no free days, sorry!";
  return ["I'm free on these days:", ...dates.map((d) => dayLine(d, thisYear))].join('\n');
}

// Google gives an all-day date as "2026-12-05" and a timed one as an ISO
// date-time; either way the local calendar day is what matters.
function localDay(s) {
  if (typeof s !== 'string' || !s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return fromYmd(s);
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/**
 * The days Google Calendar events (as /api/google-calendar returns them:
 * { title, start, end, allDay }) sit on, between `from` and `to`:
 * Map day -> [titles], the same shape as dateSuggest's busyDays.
 * An all-day event's end date is exclusive; a timed one ending at midnight
 * doesn't take the next day.
 */
export function googleBusyDays(events, { from, to }) {
  const map = new Map();
  (events || []).forEach((e) => {
    const start = localDay(e?.start);
    if (!start) return;
    let first = ymd(start);
    let last = first;
    const end = localDay(e.end);
    if (end) {
      if (e.allDay) last = addDays(ymd(end), -1);
      else {
        const endsAtMidnight = end.getHours() === 0 && end.getMinutes() === 0 && end > start;
        last = endsAtMidnight ? addDays(ymd(end), -1) : ymd(end);
      }
    }
    if (last < first) last = first;
    if (first < from) first = from;
    for (let d = first, n = 0; d <= last && d <= to && n < 60; d = addDays(d, 1), n += 1) {
      const list = map.get(d) || [];
      const title = e.title || 'Busy';
      if (!list.includes(title)) list.push(title);
      map.set(d, list);
    }
  });
  return map;
}

/** Two day -> [titles] maps as one. */
export function mergeBusy(...maps) {
  const out = new Map();
  maps.forEach((m) => m?.forEach((titles, day) => {
    const list = out.get(day) || [];
    titles.forEach((t) => { if (!list.includes(t)) list.push(t); });
    out.set(day, list);
  }));
  return out;
}
