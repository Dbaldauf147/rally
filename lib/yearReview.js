// A year of Rally in numbers, for Prep Day's Year in Review page. Totals and
// names of things only — no notes, no addresses beyond an event's own location,
// no contact details.
//
// Pure, so it can be tested; api/year-review.js does the reading.
import { normalizeRecurrence, occurrenceDayForYear } from '../src/lib/recurrence.js';
import { buildVoteStats, isYesMaybe } from '../src/lib/attendance.js';
import { isHiddenFrom } from '../src/lib/eventVisibility.js';

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_SPAN_DAYS = 60; // longer is a stale endDate, as elsewhere in the app
const TOP = 5;

const ET = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
/** The Eastern calendar day of a moment. The server runs in UTC, where an 8pm
 *  dinner is already tomorrow. */
export const etDay = (d) => ET.format(d);

const toDate = (v) => {
  if (!v) return null;
  const d = v.toDate ? v.toDate() : new Date(v);
  return isNaN(d) ? null : d;
};
const utc = (day) => Date.parse(`${day}T00:00:00Z`);
const addDays = (day, n) => new Date(utc(day) + n * 86400000).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((utc(b) - utc(a)) / 86400000);
const isWeekend = (day) => [0, 6].includes(new Date(utc(day)).getUTCDay());
const clean = (s) => String(s || '').trim().replace(/\s+/g, ' ');

/** When an event happened in `year`: { start, end } day keys, or null. */
export function eventDaysInYear(event, year) {
  const anchor = toDate(event.date);
  if (!anchor) return null;
  const first = etDay(anchor);
  const last = toDate(event.endDate);
  const span = last ? daysBetween(first, etDay(last)) : 0;
  const nights = span >= 0 && span <= MAX_SPAN_DAYS ? span : 0;
  let start = first;
  const rule = normalizeRecurrence(event.recurrence);
  if (rule) {
    const d = occurrenceDayForYear(rule, year);
    if (!d) return null;
    start = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }
  if (!start.startsWith(`${year}-`)) return null;
  return { start, end: addDays(start, nights), nights };
}

/** Finalized, dated, not cancelled, and not being kept secret from the owner. */
export const countsForReview = (event, email) => (
  event?.stage === 'finalized' && !event.dateTBD && !event.cancelled && !isHiddenFrom(event, email)
);

const isSelf = (key, m, { uid, email, emailKey }) => (
  key === uid || key === emailKey || clean(m.email).toLowerCase() === email
);

function wentAlong(key, m, members, voteStats, anyAnswer) {
  if (m.attendance === 'notgoing' || m.rsvp === 'no') return false;
  if (m.attendance === 'going' || m.rsvp === 'yes') return true;
  // Nobody was asked (a plan typed straight in): the list is who was there.
  if (!anyAnswer) return !m.skipVote;
  return isYesMaybe(key, m, members, voteStats);
}

function topCounts(map) {
  return [...map.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, TOP);
}
const bump = (map, name) => {
  const key = name.toLowerCase();
  const row = map.get(key) || { name, count: 0 };
  row.count += 1;
  map.set(key, row);
};

/** PTO days in the year, up to `today`: the entry's own number of days when it
 *  has one, else its weekdays. */
export function ptoDaysInYear(pto, year, today) {
  let total = 0;
  for (const e of Array.isArray(pto?.entries) ? pto.entries : []) {
    let start = String(e?.start || '').slice(0, 10);
    let end = String(e?.end || e?.start || '').slice(0, 10);
    if (!DAY_RE.test(start)) continue;
    if (!DAY_RE.test(end)) end = start;
    if (end < start) [start, end] = [end, start];
    const from = start < `${year}-01-01` ? `${year}-01-01` : start;
    const to = [end, `${year}-12-31`, today].sort()[0];
    if (to < from) continue;
    const days = Number(e.days);
    if (days > 0 && from === start && to === end) { total += days; continue; }
    for (let d = from; d <= to; d = addDays(d, 1)) if (!isWeekend(d)) total += 1;
  }
  return Math.round(total * 10) / 10;
}

/**
 * @param events  [{ ...event, id, dateOptions }] the owner's events, any stage
 * @param who     { uid, email, emailKey }
 * @param today   Eastern YYYY-MM-DD; later events are counted as still to come
 */
export function rallyYear({ events, reachOuts, pto, who, year, today }) {
  const months = Array(12).fill(0);
  const people = new Map();
  const places = new Map();
  const planDays = new Set();
  const trips = [];
  let count = 0;
  let hosted = 0;
  let stillToCome = 0;
  let biggest = null;

  for (const ev of events || []) {
    if (!countsForReview(ev, who.email)) continue;
    const when = eventDaysInYear(ev, year);
    if (!when) continue;
    const members = ev.members && typeof ev.members === 'object' ? ev.members : {};
    const rows = Object.entries(members).filter(([, m]) => m && typeof m === 'object');
    if (rows.some(([k, m]) => isSelf(k, m, who) && (m.attendance === 'notgoing' || m.rsvp === 'no'))) continue;
    if (when.start > today) { stillToCome += 1; continue; }

    count += 1;
    if (ev.createdBy === who.uid) hosted += 1;
    months[Number(when.start.slice(5, 7)) - 1] += 1;
    for (let d = when.start; d <= when.end && d <= today && d.startsWith(`${year}-`); d = addDays(d, 1)) planDays.add(d);
    const title = clean(ev.title) || 'Untitled event';
    if (when.nights > 0) trips.push({ title, start: when.start, end: when.end, nights: when.nights, location: clean(ev.location) });
    if (clean(ev.location)) bump(places, clean(ev.location));

    const voteStats = buildVoteStats(ev.dateOptions || []);
    const others = rows.filter(([k, m]) => !isSelf(k, m, who));
    const anyAnswer = others.some(([k, m]) => voteStats[k]?.total || ['going', 'notgoing'].includes(m.attendance) || ['yes', 'no', 'maybe'].includes(m.rsvp));
    const names = new Map(); // one person can sit under two member rows
    for (const [k, m] of others) {
      const name = clean(m.name);
      if (name && wentAlong(k, m, members, voteStats, anyAnswer)) names.set(name.toLowerCase(), name);
    }
    for (const name of names.values()) bump(people, name);
    if (names.size && (!biggest || names.size > biggest.people)) biggest = { title, date: when.start, people: names.size };
  }

  // Only the latest reach-out per contact is stored, so this can say how many
  // people were last reached this year — not how many times.
  const reached = (Array.isArray(reachOuts) ? reachOuts : [])
    .filter((c) => String(c?.lastReachOut || '').startsWith(`${year}-`) && c.lastReachOut <= today).length;

  trips.sort((a, b) => b.nights - a.nights || a.start.localeCompare(b.start));
  return {
    events: count,
    hosted,
    stillToCome,
    planDays: planDays.size,
    months,
    trips: trips.length,
    tripNights: trips.reduce((s, t) => s + t.nights, 0),
    longestTrips: trips.slice(0, TOP),
    people: people.size,
    topPeople: topCounts(people),
    topPlaces: topCounts(places),
    biggest,
    ptoDays: ptoDaysInYear(pto, year, today),
    peopleReached: reached,
  };
}
