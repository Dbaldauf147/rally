// The Plans page's three-week grid as plain data, so it can be built on the
// server (api/plans-grid-export.js) and drawn somewhere other than the page —
// Prep Day puts it at the top of the weekly meal-vote email.
//
// Mirrors src/components/Plans.jsx: the same Monday-anchored three weeks, the
// same four kinds of line in each cell (holidays, voting dates, finalized Rally
// events, Google Calendar events) in the same order, the same dedupe and sort
// for Google events, and the same rain/storm-only weather. Change both.
//
// All dates are local. The endpoint pins the process to the owner's timezone
// so "local" means what it means in their browser.
import { isRecurring, occurrencesInRange } from '../src/lib/recurrence.js';
import { VOTING_TYPES } from '../src/electionDates.js';
import { wetDay } from '../src/lib/weather.js';
import { occurrencesInRange as holidayOccurrences } from '../src/lib/holidayRules.js';
import { defaultHolidays, normalizeHoliday } from '../src/lib/holidayStore.js';

export const WEEK_LABELS = ['This week', 'Next week', 'Week after next'];
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const pad = (n) => String(n).padStart(2, '0');
export const toDateStr = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

// Google gives all-day events as "2026-05-04"; new Date() would read that as
// UTC midnight and roll it back a day west of UTC. Same as Plans.jsx.
export function parseEventDate(s) {
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [y, m, d] = s.split('-').map(Number);
    return new Date(y, m - 1, d);
  }
  const d = new Date(s);
  return isNaN(d) ? null : d;
}

const timeText = (d) => {
  const h = d.getHours();
  return `${h % 12 || 12}:${pad(d.getMinutes())} ${h < 12 ? 'AM' : 'PM'}`;
};

/** The 21 days shown, Monday of the week holding `today` first. */
export function plansWindow(today = new Date()) {
  const t = startOfDay(today);
  const start = addDays(t, -((t.getDay() + 6) % 7));
  return { start, end: addDays(start, 20) };
}

/**
 * Google events from every selected calendar → { 'YYYY-MM-DD': [{ title, time, color }] }.
 * `calendars` is [{ color, events: [{ title, start, end, allDay }] }].
 */
export function googleByDay(calendars, winStart, winEnd) {
  const map = {};
  for (const cal of calendars || []) {
    for (const evt of cal?.events || []) {
      const start = parseEventDate(evt.start);
      if (!start) continue;
      const end = parseEventDate(evt.end || evt.start) || start;
      const days = [];
      if (evt.allDay) {
        // Google's all-day end is exclusive.
        for (let d = startOfDay(start); d < end || days.length === 0; d = addDays(d, 1)) {
          days.push(d);
          if (days.length > 400) break;
        }
      } else days.push(startOfDay(start));
      for (const d of days) {
        if (d < winStart || d > winEnd) continue;
        const ds = toDateStr(d);
        const list = (map[ds] = map[ds] || []);
        // Same title at the same start = the same event on two calendars.
        const key = `${(evt.title || '').trim().toLowerCase()}|${evt.allDay ? 'allday' : start.getTime()}`;
        if (list.some((e) => e._key === key)) continue;
        list.push({
          _key: key,
          title: evt.title || '(No title)',
          time: evt.allDay ? '' : timeText(start),
          color: cal.color || '#4285F4',
          allDay: !!evt.allDay,
          rawStart: start.getTime(),
        });
      }
    }
  }
  for (const ds of Object.keys(map)) {
    map[ds].sort((a, b) => (a.allDay === b.allDay ? a.rawStart - b.rawStart : a.allDay ? -1 : 1));
    map[ds] = map[ds].map(({ title, time, color }) => ({ title, time, color }));
  }
  return map;
}

/**
 * The holidays ticked "Cal" → { 'YYYY-MM-DD': [name] }, as getHolidayMap in
 * src/holidays.js. `list` is the Holidays page's saved list; the built-in
 * defaults when there isn't one.
 */
export function holidayMap(list, winStart, winEnd) {
  const all = Array.isArray(list) && list.length ? list.map(normalizeHoliday) : defaultHolidays();
  const map = {};
  for (const y of new Set([winStart.getFullYear(), winEnd.getFullYear()])) {
    for (const h of all) {
      if (!h.calendar) continue;
      for (const o of holidayOccurrences(h, `${y}-01-01`, `${y}-12-31`, all)) {
        for (const ds of o.dates) {
          const names = (map[ds] = map[ds] || []);
          if (!names.includes(h.name)) names.push(h.name);
        }
      }
    }
  }
  return map;
}

const toDate = (v) => {
  if (!v) return null;
  const d = typeof v.toDate === 'function' ? v.toDate() : new Date(v);
  return isNaN(d) ? null : d;
};

/** Finalized, dated, not-cancelled Rally events → { 'YYYY-MM-DD': [{ title, repeating }] }. */
export function rallyByDay(events, winStart, winEnd) {
  const map = {};
  const rangeEnd = new Date(winEnd.getFullYear(), winEnd.getMonth(), winEnd.getDate(), 23, 59, 59);
  for (const ev of events || []) {
    if (!ev || ev.stage !== 'finalized' || ev.dateTBD || ev.cancelled) continue;
    const spans = isRecurring(ev)
      ? occurrencesInRange(ev, winStart, rangeEnd).map((o) => ({ start: o.start, end: o.end }))
      : (() => {
          const start = toDate(ev.date);
          if (!start) return [];
          return [{ start, end: toDate(ev.endDate) || start }];
        })();
    for (const { start, end } of spans) {
      let cur = startOfDay(start);
      const last = startOfDay(end);
      for (let i = 0; i < 400 && cur <= last; i++, cur = addDays(cur, 1)) {
        if (cur < winStart || cur > winEnd) continue;
        const ds = toDateStr(cur);
        const list = (map[ds] = map[ds] || []);
        if (!list.some((r) => r.id === ev.id)) list.push({ id: ev.id, title: ev.title || '(untitled)', repeating: isRecurring(ev) });
      }
    }
  }
  for (const ds of Object.keys(map)) map[ds] = map[ds].map(({ title, repeating }) => ({ title, repeating }));
  return map;
}

/**
 * The grid: { weeks: [{ label, days: [{ date, weekday, label, today, weather,
 * holidays, voting, rally, events }] }] }, three weeks of seven days.
 * `weather` is the rain/storm line only ({ icon, precip, label }) or null.
 */
export function buildPlansGrid({ today = new Date(), google = {}, rally = {}, votingEvents = [], holidays = {}, weather = {} } = {}) {
  const { start } = plansWindow(today);
  const todayStr = toDateStr(today);
  const voting = {};
  for (const v of votingEvents || []) {
    if (!v?.date || !/^\d{4}-\d{2}-\d{2}$/.test(v.date)) continue;
    const meta = VOTING_TYPES[v.type] || VOTING_TYPES.other;
    (voting[v.date] = voting[v.date] || []).push({ label: v.label, icon: meta.icon, color: meta.color });
  }
  const weeks = WEEK_LABELS.map((label, w) => ({
    label,
    days: WEEKDAYS.map((weekday, i) => {
      const d = addDays(start, w * 7 + i);
      const ds = toDateStr(d);
      const wet = wetDay(weather[ds]);
      return {
        date: ds,
        weekday,
        label: `${MONTHS[d.getMonth()]} ${d.getDate()}`,
        today: ds === todayStr,
        weather: wet ? { icon: wet.icon || '', precip: wet.precip ?? null, label: wet.label || '' } : null,
        holidays: holidays[ds] || [],
        voting: voting[ds] || [],
        rally: rally[ds] || [],
        events: google[ds] || [],
      };
    }),
  }));
  return { weeks };
}
