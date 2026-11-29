import { createHash } from 'node:crypto';

// What a boat event from Kismet becomes in Rally.
//
// Kismet (the boat's own app, a separate deployment with its own store) can mark an event
// "add to Rally every year". Each year it posts that year's occurrence to
// POST /api/kismet-events, and this module turns the post into Rally event fields.
// It's pure so the date handling — the part that's easy to get a day wrong — has tests.
//
// Kismet sends calendar dates ('YYYY-MM-DD') and an optional 'HH:MM', never instants, because
// "the 14th" is the 14th wherever a phone is. Rally stores Timestamps, so the conversion
// happens here, in the boat's time zone: an all-day event is local midnight (what Rally's own
// form stores, with allDay: true), and a timed one is that clock time on that day.

export const DEFAULT_TIMEZONE = 'America/New_York';
// The same guard Rally applies elsewhere (lib/recurrence.js): a longer range is bad data.
export const MAX_SPAN_DAYS = 60;

const str = (v, max) => String(v == null ? '' : v).trim().slice(0, max);

export function validDateKey(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v ?? ''));
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const probe = new Date(Date.UTC(y, mo - 1, d));
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === mo - 1 && probe.getUTCDate() === d;
}

export function validTime(v) {
  const m = /^(\d{2}):(\d{2})$/.exec(String(v ?? ''));
  return !!m && Number(m[1]) <= 23 && Number(m[2]) <= 59;
}

// How far `tz` is ahead of UTC at instant `ms`, in ms.
function offsetAt(ms, tz) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(ms));
  const get = (t) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/**
 * The instant at which it is `dateKey` `hhmm` on the wall clock in `tz`. Two passes, because the
 * offset to subtract depends on which side of a DST change the answer lands.
 */
export function zonedInstant(dateKey, hhmm, tz = DEFAULT_TIMEZONE) {
  const [y, m, d] = dateKey.split('-').map(Number);
  const [h, mi] = hhmm ? hhmm.split(':').map(Number) : [0, 0];
  const wall = Date.UTC(y, m - 1, d, h, mi);
  let ms = wall - offsetAt(wall, tz);
  ms = wall - offsetAt(ms, tz);
  return new Date(ms);
}

/**
 * Validates a post from Kismet. Returns { error } or { value } where value is the clean input.
 * Throws nothing: a malformed body is the caller's 400, not this endpoint's 500.
 */
export function parseKismetEvent(body) {
  const b = body && typeof body === 'object' ? body : {};
  const externalId = str(b.externalId, 200);
  if (!externalId) return { error: 'externalId is required' };
  const title = str(b.title, 200);
  if (!title) return { error: 'title is required' };
  if (!validDateKey(b.date)) return { error: 'date must be YYYY-MM-DD' };
  const date = b.date;
  let endDate = '';
  if (b.endDate) {
    if (!validDateKey(b.endDate)) return { error: 'endDate must be YYYY-MM-DD' };
    if (b.endDate < date) return { error: 'endDate is before date' };
    const span = (Date.parse(`${b.endDate}T00:00:00Z`) - Date.parse(`${date}T00:00:00Z`)) / 86400000;
    if (span > MAX_SPAN_DAYS) return { error: `an event can run at most ${MAX_SPAN_DAYS} days` };
    if (b.endDate !== date) endDate = b.endDate;
  }
  const time = b.time ? String(b.time) : '';
  if (time && !validTime(time)) return { error: 'time must be HH:MM' };
  return {
    value: {
      externalId,
      title,
      date,
      endDate,
      time,
      location: str(b.place, 300),
      description: str(b.notes, 2000),
      board: str(b.board, 64),
      eventId: str(b.eventId, 64),
      year: Number.isFinite(Number(b.year)) ? Math.trunc(Number(b.year)) : Number(date.slice(0, 4)),
      // Which edit of the Kismet event this is. A resend only overwrites Rally's copy when it's
      // newer, so the daily resend from Kismet never clobbers an edit someone made in Rally.
      revision: Number.isFinite(Number(b.revision)) ? Number(b.revision) : 0,
    },
  };
}

/**
 * The Kismet-owned fields of the Rally event: what a resend may overwrite. Everything else on
 * the event — members, RSVPs, boat-day rosters, expenses, a cancellation — is Rally's and is
 * never touched after creation.
 */
export function rallyFieldsFor(v, tz = DEFAULT_TIMEZONE) {
  const start = zonedInstant(v.date, v.time, tz);
  // An end day with no end time keeps the start's time, matching Rally's own event form.
  const end = v.endDate ? zonedInstant(v.endDate, v.time, tz) : null;
  return {
    title: v.title,
    description: v.description,
    location: v.location,
    start,
    end,
    allDay: !v.time,
    dateTBD: false,
    source: 'kismet',
    externalId: v.externalId,
    kismet: { board: v.board, eventId: v.eventId, year: v.year, revision: v.revision },
  };
}

// 'YYYY-MM-DD' for an instant, on the boat's calendar.
export function dateKeyIn(date, tz = DEFAULT_TIMEZONE) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(date);
  const get = (t) => p.find((x) => x.type === t)?.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

const asDate = (v) => (v?.toDate ? v.toDate() : v instanceof Date ? v : v ? new Date(v) : null);

/**
 * Whether a Rally copy of a Kismet event is still to come (its last day hasn't passed on the
 * boat's calendar). Only these follow the Kismet event — an edit moves them, a delete removes
 * them. A past year is a record: it may carry RSVPs, a roster and expenses, and a change made in
 * Kismet is a decision about the future, not a rewrite of what already happened.
 */
export function isNotOver(data, now = new Date(), tz = DEFAULT_TIMEZONE) {
  const last = asDate(data?.endDate) || asDate(data?.date);
  if (!last || isNaN(last.getTime())) return true;   // no usable date: nothing to keep it for
  return dateKeyIn(last, tz) >= dateKeyIn(now, tz);
}

// The name the delete path was written against.
export const shouldRemoveOnKismetDelete = isNotOver;

// ---- Rally → Kismet ----
//
// An edit made in Rally to a Kismet event's name, notes, place or dates goes back to Kismet.
// Rather than hook every screen that can change those (several write Firestore directly), the
// change is detected from the content: each time Kismet writes the event, the fingerprint of
// those fields is stored as `kismet.syncedHash`, and an event whose fields no longer match it has
// been edited here since. See lib/kismetPush.js.


export const KISMET_APP_URL = 'https://kismet-sepia.vercel.app';

/** The fingerprint of the fields Kismet and Rally share. Accepts Firestore Timestamps or Dates. */
export function kismetFieldsHash(data) {
  const ms = (v) => { const d = asDate(v); return d && !isNaN(d.getTime()) ? d.getTime() : null; };
  const basis = JSON.stringify([
    String(data?.title ?? ''), String(data?.description ?? ''), String(data?.location ?? ''),
    ms(data?.date), ms(data?.endDate), !!data?.allDay,
  ]);
  return createHash('sha256').update(basis).digest('hex').slice(0, 32);
}

/**
 * The Rally event as Kismet's fields: calendar dates and a clock time on the boat's calendar.
 * Kismet keeps one time for the event, so an end time set here isn't sent — only the end day.
 */
export function kismetPayloadFrom(data, tz = DEFAULT_TIMEZONE) {
  const start = asDate(data?.date);
  if (!start || isNaN(start.getTime())) return null;
  const date = dateKeyIn(start, tz);
  const end = asDate(data?.endDate);
  const endKey = end && !isNaN(end.getTime()) ? dateKeyIn(end, tz) : '';
  let time = '';
  if (!data?.allDay) {
    const p = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(start);
    time = `${p.find((x) => x.type === 'hour').value}:${p.find((x) => x.type === 'minute').value}`;
  }
  return {
    board: String(data?.kismet?.board || ''),
    eventId: String(data?.kismet?.eventId || ''),
    title: String(data?.title || '').trim(),
    date,
    endDate: endKey > date ? endKey : '',
    time,
    place: String(data?.location || ''),
    notes: String(data?.description || ''),
  };
}
