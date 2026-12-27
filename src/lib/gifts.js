// "Dan's Gifts": the tab on an event with a Secret Santa that gathers the
// people its owner is buying for — whoever they drew in each draw on the
// event, plus a few people they always buy for — with the gift ideas saved
// for each of them on the Friends page (`giftIdeas` on the friend doc).
//
// It shows the owner's own Secret Santa pick, so it is theirs alone: the
// event page offers the tab only to the app's owner. Nothing here is stored
// on the event. Joanne, Mom, Dad, Yejoon and Shannon are always on the list; anyone added on
// top of them is kept on the owner's user doc:
//   giftPeople: { [eventId]: [name…] }
// and so is the tag from a name to a Friends contact, for a name the list
// can't place on its own:
//   giftFriendLinks: { [name]: friendId }

// The people the owner buys for every year, whatever the draw: they lead the
// list on every event and can't be taken off it. `relation` is how the list
// names them beside their own name. A single name ("Joanne") finds the one
// Friends contact with that first name — see findFriend.
export const ALWAYS_GIFT_PEOPLE = [
  { name: 'Joanne', relation: '' },
  { name: 'Sally Baldauf', relation: 'Mom' },
  { name: 'Brian Baldauf', relation: 'Dad' },
  { name: 'Yejoon', relation: '' },
  { name: 'Shannon Seo', relation: '' },
];

const norm = (s) => String(s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

const alwaysEntry = (name) => ALWAYS_GIFT_PEOPLE.find((p) => norm(p.name) === norm(name));

export const isAlwaysGiftPerson = (name) => !!alwaysEntry(name);

/** "Mom" for Sally Baldauf; '' for anyone the list has no word for. */
export const giftRelation = (name) => alwaysEntry(name)?.relation || '';

/**
 * Everyone the owner buys for besides their Secret Santa picks: the people
 * they always buy for, then the extras saved for the event — tidied, with no
 * blanks and no repeats.
 */
export function giftPeople(saved) {
  const seen = new Set();
  const out = [];
  for (const raw of [...ALWAYS_GIFT_PEOPLE.map((p) => p.name), ...(Array.isArray(saved) ? saved : [])]) {
    const name = String(raw ?? '').trim().replace(/\s+/g, ' ').slice(0, 80);
    if (!name || seen.has(norm(name))) continue;
    seen.add(norm(name));
    out.push(name);
  }
  return out;
}

/** The part of the list that is saved: the extras, without the always-people. */
export const extraGiftPeople = (list) => giftPeople(list).filter((n) => !isAlwaysGiftPerson(n));

/**
 * The key a person is tagged under: their name, or their email when they have
 * no name — tidied and lower-cased, so the tag survives a change of capitals.
 */
export const giftLinkKey = (person) => norm(person?.name) || norm(person?.email);

/**
 * The saved tags, tidied: { [giftLinkKey]: friendId }. A tag is the owner
 * saying "this name is that Friends contact", for a name the matching below
 * can't place. Kept on the owner's user doc as `giftFriendLinks`, one map for
 * every event — Mom is the same contact whichever list she is on.
 */
export function giftFriendLinks(saved) {
  const out = {};
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return out;
  for (const [k, v] of Object.entries(saved)) {
    const key = norm(k);
    const id = typeof v === 'string' ? v.trim() : '';
    if (key && id) out[key] = id;
  }
  return out;
}

/** The friend a person is tagged to, or null — also when that contact is gone. */
export function taggedFriend(friends, person, links) {
  const id = giftFriendLinks(links)[giftLinkKey(person)];
  if (!id) return null;
  return (Array.isArray(friends) ? friends : []).find((f) => f && typeof f === 'object' && f.id === id) || null;
}

/**
 * The Friends contact for a person: the one they are tagged to (`links`, see
 * giftFriendLinks) if any, then by email, then by a name only one contact
 * has. A one-word name with no exact match falls back to the only contact
 * with that first name, so "Joanne" finds "Joanne (Joo Yeon) Seo".
 */
export function findFriend(friends, person, links) {
  const tagged = taggedFriend(friends, person, links);
  if (tagged) return tagged;
  const list = (Array.isArray(friends) ? friends : []).filter((f) => f && typeof f === 'object');
  const email = norm(person?.email);
  if (email) {
    const hit = list.find((f) => norm(f.email) === email);
    if (hit) return hit;
  }
  const name = norm(person?.name);
  if (!name) return null;
  const hits = list.filter((f) => norm(f.name) === name);
  if (hits.length > 0) return hits.length === 1 ? hits[0] : null;
  if (name.includes(' ')) return null;
  const first = list.filter((f) => norm(f.name).split(' ')[0] === name);
  return first.length === 1 ? first[0] : null;
}

/** A friend's gift ideas as clean lines. */
export function giftIdeasOf(friend) {
  return (Array.isArray(friend?.giftIdeas) ? friend.giftIdeas : [])
    .map((g) => String(g ?? '').trim())
    .filter(Boolean);
}

/**
 * Who `me` drew in one draw's record for the year: the receiver as
 * { key, name, email }, or null when nothing is drawn or they aren't in it.
 * `me` is { uid, email }; the giver is matched by member key, then email.
 */
export function myPick(record, me) {
  const pairs = Array.isArray(record?.pairs) ? record.pairs : [];
  const email = norm(me?.email);
  const mine = pairs.find((p) => p?.giver && ((me?.uid && p.giver.key === me.uid) || (email && norm(p.giver.email) === email)));
  if (!mine?.receiver) return null;
  return { key: String(mine.receiver.key || ''), name: String(mine.receiver.name || '').trim(), email: String(mine.receiver.email || '').trim() };
}

/**
 * A line of text as pieces to render: plain text and links. Only http(s)
 * addresses become links, and punctuation that ends a sentence stays out of
 * the address.
 */
export function linkify(text) {
  const out = [];
  const re = /https?:\/\/[^\s<>"']+/g;
  const s = String(text ?? '');
  let last = 0;
  for (const m of s.matchAll(re)) {
    let url = m[0];
    const trail = url.match(/[.,;:!?)\]]+$/);
    if (trail) url = url.slice(0, -trail[0].length);
    if (m.index > last) out.push({ text: s.slice(last, m.index) });
    out.push({ text: url, href: url });
    last = m.index + url.length;
  }
  if (last < s.length) out.push({ text: s.slice(last) });
  return out;
}

// Generic gift ideas: things that would suit nearly anyone, for when a pick
// has no ideas of their own. They belong to no person and no event, so they
// are one list on the owner's user doc — `genericGiftIdeas: [text…]` — shown
// on the "Gift Ideas" tab of every event with a Secret Santa.
export const MAX_GENERIC_IDEAS = 200;
export const MAX_GENERIC_IDEA_TEXT = 300;

/** One idea as it is stored: a single tidy line, or '' when it says nothing. */
export const cleanGenericIdea = (raw) => String(raw ?? '').trim().replace(/\s+/g, ' ').slice(0, MAX_GENERIC_IDEA_TEXT);

/** The saved list, tidied: no blanks, no repeats (whatever the capitals). */
export function genericGiftIdeas(saved) {
  const seen = new Set();
  const out = [];
  for (const raw of Array.isArray(saved) ? saved : []) {
    const idea = cleanGenericIdea(raw);
    if (!idea || seen.has(norm(idea))) continue;
    seen.add(norm(idea));
    out.push(idea);
    if (out.length >= MAX_GENERIC_IDEAS) break;
  }
  return out;
}

/**
 * The list with one more idea on the end: { list } on success, { error } when
 * there is nothing to add, it is already there, or the list is full.
 */
export function addGenericIdea(saved, raw) {
  const list = genericGiftIdeas(saved);
  const idea = cleanGenericIdea(raw);
  if (!idea) return { error: 'Type an idea first.' };
  if (list.some((x) => norm(x) === norm(idea))) return { error: 'That idea is already on the list.' };
  if (list.length >= MAX_GENERIC_IDEAS) return { error: `The list is full (${MAX_GENERIC_IDEAS} ideas). Remove one first.` };
  return { list: [...list, idea] };
}

// What the owner has bought, kept per event and per year on their user doc:
//   giftStatus: { [eventId]: { [year]: { [rowKey]: { got, wrapped, card, gift, arrivesFrom, arrivesTo } } } }
// `got` is the tick ("bought it"), `wrapped` the second tick ("wrapped it"),
// `card` whether they need a card too ('yes', 'no' or '' for not decided),
// `gift` what they got, in their own words, and `arrivesFrom` / `arrivesTo`
// when it should turn up ('YYYY-MM-DD'; a single day has no `arrivesTo`).
// A Secret Santa pick is keyed by its draw, not by who was drawn, so the row
// keeps its note if a guest is renamed; everyone else is keyed by name.

/** The key one row of the list is saved under. */
export function giftRowKey(row) {
  if (row?.kind === 'pick') return `pick:${String(row.drawId || '').trim() || 'main'}`;
  const name = norm(row?.name);
  return name ? `person:${name}` : '';
}

const GIFT_TEXT_MAX = 300;

const isoDay = (v) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s ? s : '';
};

/**
 * When a gift should arrive, tidied: { arrivesFrom, arrivesTo }. A range needs
 * a start; an end before the start is turned round, and an end on the start
 * day is just that day.
 */
export function cleanArrives(from, to) {
  let a = isoDay(from);
  let b = isoDay(to);
  if (!a) [a, b] = [b, ''];
  if (a && b && b < a) [a, b] = [b, a];
  if (b === a) b = '';
  return { arrivesFrom: a, arrivesTo: b };
}

/** Whether a card is needed: 'yes', 'no', or '' when not decided. */
export const cleanCard = (v) => (v === 'yes' || v === 'no' ? v : '');

/** One saved entry, tidied: { got, wrapped, card, gift, arrivesFrom, arrivesTo }. */
export function cleanGiftEntry(v) {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  return {
    got: o.got === true,
    wrapped: o.wrapped === true,
    card: cleanCard(o.card),
    gift: String(o.gift ?? '').trim().slice(0, GIFT_TEXT_MAX),
    ...cleanArrives(o.arrivesFrom, o.arrivesTo),
  };
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayText = (s) => `${MONTH_SHORT[Number(s.slice(5, 7)) - 1]} ${Number(s.slice(8, 10))}`;

/** "Dec 18", "Dec 18 – 22", "Dec 30 – Jan 2", or '' when no date is set. */
export function giftArrivesText(entry) {
  const { arrivesFrom: a, arrivesTo: b } = cleanArrives(entry?.arrivesFrom, entry?.arrivesTo);
  if (!a) return '';
  if (!b) return dayText(a);
  return a.slice(0, 7) === b.slice(0, 7) ? `${dayText(a)} – ${Number(b.slice(8, 10))}` : `${dayText(a)} – ${dayText(b)}`;
}

/**
 * A row's colour from its two ticks: 'done' (got it and wrapped — green),
 * 'half' (one of the two — yellow) or '' (neither).
 */
export const giftRowState = (entry) => {
  const n = (entry?.got === true ? 1 : 0) + (entry?.wrapped === true ? 1 : 0);
  return n === 2 ? 'done' : n === 1 ? 'half' : '';
};
export const GIFT_ROW_COLORS = { done: '#F0FDF4', half: '#FEFCE8' };

const STATE_RANK = { '': 0, half: 1, done: 2 };
/**
 * Rows ordered by their colour: untouched first, yellow (half) in the middle,
 * green (done) at the bottom. Stable, so rows keep their order within each
 * band. `entryOf(row)` gives the row's { got, wrapped } (default: the row).
 */
export function sortGiftRows(rows, entryOf = (r) => r) {
  return (Array.isArray(rows) ? rows : [])
    .map((row, i) => ({ row, i, rank: STATE_RANK[giftRowState(entryOf(row))] }))
    .sort((a, b) => a.rank - b.rank || a.i - b.i)
    .map((x) => x.row);
}

/** The saved entries for one event's year, tidied: { [rowKey]: cleanGiftEntry }. */
export function giftStatusFor(saved, eventId, year) {
  const all = saved && typeof saved === 'object' ? saved : {};
  const forYear = all?.[eventId]?.[String(year)];
  const out = {};
  if (!forYear || typeof forYear !== 'object' || Array.isArray(forYear)) return out;
  for (const [k, v] of Object.entries(forYear)) {
    if (k) out[k] = cleanGiftEntry(v);
  }
  return out;
}

/** How many of `keys` are ticked off in `status`. */
export const giftsBought = (status, keys) => (Array.isArray(keys) ? keys : [])
  .filter((k) => status?.[k]?.got === true).length;

/** How many of `keys` are ticked as wrapped in `status`. */
export const giftsWrapped = (status, keys) => (Array.isArray(keys) ? keys : [])
  .filter((k) => status?.[k]?.wrapped === true).length;

// The scheduled gift email's settings, on the owner's user doc as `giftEmail`.
// `frequency` is 'daily', 'weekly', 'twiceweekly' or 'every2weeks'; a weekly
// email goes on `sendWeekday` (0 = Sunday), a twice-weekly one on
// `sendWeekday` and `sendWeekday2`, and `every2weeks` on `sendWeekday` every
// other week. Each year it starts on `startDate` ('MM-DD'; '' = as soon as
// names are drawn) and stops once the event has passed. `phases` change the
// schedule part way through the season, the same dates every year: from each
// phase's `from` ('MM-DD') its own frequency and days apply, until the next
// phase. It goes out at 8 AM in `timezone` — see api/gift-digest.js.
export const GIFT_EMAIL_FREQUENCIES = ['daily', 'weekly', 'twiceweekly', 'every2weeks'];
export const GIFT_EMAIL_MAX_PHASES = 4;
const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
/** 'MM-DD' when `v` is a real calendar day (Feb 29 allowed), else ''. */
export function cleanMonthDay(v) {
  const m = /^(\d{2})-(\d{2})$/.exec(typeof v === 'string' ? v.trim() : '');
  if (!m) return '';
  const month = Number(m[1]); const day = Number(m[2]);
  return month >= 1 && month <= 12 && day >= 1 && day <= DAYS_IN_MONTH[month - 1] ? `${m[1]}-${m[2]}` : '';
}
const weekdayOr = (v, fallback) => {
  const n = Number(v);
  return v !== '' && v != null && Number.isInteger(n) && n >= 0 && n <= 6 ? n : fallback;
};
/** How often and on which days: the part of the settings a phase can change. */
export function cleanGiftEmailRule(v) {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const sendWeekday = weekdayOr(o.sendWeekday, 0);
  let sendWeekday2 = weekdayOr(o.sendWeekday2, (sendWeekday + 3) % 7);
  if (sendWeekday2 === sendWeekday) sendWeekday2 = (sendWeekday + 3) % 7;
  return {
    frequency: GIFT_EMAIL_FREQUENCIES.includes(o.frequency) ? o.frequency : 'weekly',
    sendWeekday,
    sendWeekday2,
  };
}
export function cleanGiftEmail(v) {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  const seen = new Set();
  const phases = (Array.isArray(o.phases) ? o.phases : [])
    .map((p) => ({ from: cleanMonthDay(p?.from), ...cleanGiftEmailRule(p) }))
    .filter((p) => p.from && !seen.has(p.from) && seen.add(p.from))
    .sort((a, b) => (a.from < b.from ? -1 : 1))
    .slice(0, GIFT_EMAIL_MAX_PHASES);
  return {
    enabled: o.enabled === true,
    ...cleanGiftEmailRule(o),
    startDate: cleanMonthDay(o.startDate),
    phases,
    timezone: typeof o.timezone === 'string' && o.timezone ? o.timezone : 'America/New_York',
    lastSentDate: typeof o.lastSentDate === 'string' ? o.lastSentDate : '',
  };
}
