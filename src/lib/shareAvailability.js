// Sharing your availability: the days in the coming stretch your Rally
// calendar has nothing on, written as a list someone can read in a text.
//
//   Free days, Thu Dec 3 – Wed Dec 16:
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
 * `from`/`to` the stretch that was looked at; `today` decides whether years
 * need writing out.
 */
export function availabilityMessage({ dates, from, to, today }) {
  const thisYear = String(today || from || '').slice(0, 4);
  const span = `${dayLine(from, thisYear)} – ${dayLine(to, thisYear)}`;
  if (!dates || dates.length === 0) return `I'm booked up ${span} — no free days, sorry!`;
  return [`I'm free on these days (${span}):`, ...dates.map((d) => dayLine(d, thisYear))].join('\n');
}
