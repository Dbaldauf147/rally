/* Wedding venues — the places being considered, kept on the user doc as
   `weddingVenues` (an array) beside the guest list.

   A venue comes from a Gmail scan (api/wedding-venues.js) or is typed in.
   A scan never undoes what was typed: it fills fields that are still empty,
   moves the status forward (never back), keeps the latest contact date, and
   adds the threads it found. A venue that was deleted is remembered by key in
   `weddingVenueDismissed`, so the next scan doesn't bring it back. */

import { normalizeReasonList } from './venueNoFit.js';
import { cleanMapsUrl } from './venueMaps.js';

// The ways of reaching out that can be recorded with the tick.
export const REACH_VIAS = [{ key: 'email', label: 'Emailed' }, { key: 'website', label: 'Via their website' }];

// 'Inquired - no response' is set by hand (a scan never picks it): the couple
// wrote, and the venue has gone quiet. A reply found later still moves it on.
export const VENUE_STATUSES = ['Researching', 'Inquired', 'Inquired - no response', 'Replied', 'Tour scheduled', 'Toured', 'Quote received', 'Booked', 'Not a fit'];

export const VENUE_FIELDS = [
  { key: 'name', label: 'Venue' },
  { key: 'status', label: 'Status' },
  { key: 'contactName', label: 'Contact' },
  { key: 'email', label: 'Email', type: 'email' },
  { key: 'phone', label: 'Phone', type: 'tel' },
  { key: 'website', label: 'Website' },
  { key: 'mapsUrl', label: 'Google Maps' },
  { key: 'location', label: 'Location', wide: true },
  { key: 'price', label: 'Pricing', wide: true },
  { key: 'venueFeeLow', label: 'Venue fee low', type: 'money' },
  { key: 'venueFeeHigh', label: 'Venue fee high', type: 'money' },
  { key: 'perPersonLow', label: 'Per person low', type: 'money' },
  { key: 'perPersonHigh', label: 'Per person high', type: 'money' },
  { key: 'allInclusive', label: 'All-inclusive', type: 'yesno' },
  { key: 'capacity', label: 'Max guests' },
  { key: 'availability', label: 'Availability' },
  { key: 'availableDates', label: 'Dates available', type: 'dates', wide: true },
  { key: 'nextStep', label: 'Next step', wide: true },
  { key: 'lastContactDate', label: 'Last contact', type: 'date' },
  { key: 'notes', label: 'Notes', wide: true, multiline: true },
];

const TEXT_KEYS = ['name', 'contactName', 'email', 'phone', 'website', 'location', 'price', 'allInclusive', 'capacity', 'availability', 'nextStep', 'summary', 'notes'];

const str = (v) => (typeof v === 'string' ? v.trim() : '');

// What a reader sometimes writes instead of leaving a field empty. From a
// scan, these mean "nothing" — kept, they'd block the real value a later
// email gives, since a scan only fills what's blank.
const FILLER = /^(?:n\/?a|none|null|unknown|tbd|tba|unspecified|not\s+(?:stated|specified|mentioned|given|provided|listed|available|known|applicable)(?:\s+yet)?|-+|—)\.?$/i;
export const isFiller = (v) => FILLER.test(str(v));

// Details a newer email can update, as long as the cell still holds what a
// scan put there (it hasn't been typed over). Who to talk to and where the
// venue is don't change email to email; these do.
const SCAN_UPDATABLE = ['price', 'capacity', 'availability', 'allInclusive'];

/* ── Prices ──
   Two ranges, each a low and a high in whole dollars: the venue fee (site or
   rental fee plus any admin fee — the flat total, whatever the head count)
   and the price per person (per plate). Kept as "$18,000"-style text so the
   cells read and filter as money; sorted by their numbers. */
export const MONEY_KEYS = ['venueFeeLow', 'venueFeeHigh', 'perPersonLow', 'perPersonHigh'];

// "$18k", "18,000", "$12.5K", "165" → 18000 / 12500 / 165; else null.
export function parseMoney(v) {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? Math.round(v) : null;
  const m = String(v ?? '').replace(/,/g, '').match(/\$?\s*(\d+(?:\.\d+)?)\s*(k|m)?\b/i);
  if (!m) return null;
  const unit = (m[2] || '').toLowerCase();
  const n = Number(m[1]) * (unit === 'k' ? 1000 : unit === 'm' ? 1e6 : 1);
  return Number.isFinite(n) ? Math.round(n) : null;
}
export const formatMoney = (n) => (n === null || n === undefined || n === '' || !Number.isFinite(Number(n)) ? '' : `$${Math.round(Number(n)).toLocaleString('en-US')}`);
export const cleanMoney = (v) => formatMoney(parseMoney(v));

// "$145–$185", "145 - 185", "$10k to $15k" → [145, 185]; one amount → [n, n].
export function parseMoneyRange(v) {
  const s = String(v ?? '').replace(/,/g, '');
  const amounts = [...s.matchAll(/\$?\s*\d+(?:\.\d+)?\s*(?:k|m)?\b/gi)].map((m) => parseMoney(m[0])).filter((n) => n !== null);
  if (!amounts.length) return null;
  return [Math.min(...amounts), Math.max(...amounts)];
}

const PER_PERSON = /^\s*\+{0,2}\s*(?:(?:\/\s*|per\s+)(?:pp|person|plate|guest|head|pax)\b|pp\b|a\s+(?:person|head|plate)\b)/i;
const ADMIN = /^\s*(?:in\s+)?(?:admin(?:istrative)?|administration)\b/i;
const MONEY_RANGE = /\$\s*\d[\d,]*(?:\.\d+)?\s*[km]?\b(?:\s*(?:-|–|—|to)\s*\$?\s*\d[\d,]*(?:\.\d+)?\s*[km]?\b)?/gi;

/* The two ranges read out of a free-text quote: every dollar amount (or
   "$a–$b" range) followed by "/pp", "per person", "per plate"… is per
   person, an admin fee is added onto the venue fee, an hourly or other rate
   is skipped, and the rest are the venue fee. Returns the four cells. */
export function rangesFromText(text) {
  const out = { venueFeeLow: '', venueFeeHigh: '', perPersonLow: '', perPersonHigh: '' };
  const fee = [];
  const pp = [];
  const admin = [];
  const s = String(text || '');
  for (const m of s.matchAll(MONEY_RANGE)) {
    const range = parseMoneyRange(m[0]);
    if (!range) continue;
    const after = s.slice(m.index + m[0].length, m.index + m[0].length + 24);
    if (PER_PERSON.test(after)) pp.push(...range);
    // The admin fee is part of the venue fee: it's added on, not a low end.
    else if (ADMIN.test(after)) admin.push(range[0]);
    // Some other rate ("$90/lane/hr", "$500 per hour") is neither range.
    else if (/^\s*(?:\/|per\b|an?\s+hour|hourly)/i.test(after)) continue;
    else fee.push(...range);
  }
  const extra = admin.reduce((sum, n) => sum + n, 0);
  if (fee.length) Object.assign(out, { venueFeeLow: formatMoney(Math.min(...fee) + extra), venueFeeHigh: formatMoney(Math.max(...fee) + extra) });
  else if (extra) Object.assign(out, { venueFeeLow: formatMoney(extra), venueFeeHigh: formatMoney(extra) });
  if (pp.length) Object.assign(out, { perPersonLow: formatMoney(Math.min(...pp)), perPersonHigh: formatMoney(Math.max(...pp)) });
  return out;
}

/* Whether the quote is all-inclusive (food, drink, staff and rentals in one
   price) or the venue is a rental you cater yourself. "Yes" / "No", or blank
   when nobody has said; anything else typed is kept as written ("Partly"). */
export function normalizeAllInclusive(v) {
  const s = typeof v === 'boolean' ? (v ? 'yes' : 'no') : str(v);
  const t = s.toLowerCase().replace(/[.!]+$/, '');
  if (!t) return '';
  if (/^(y|yes|true|x|✓|✔|all[- ]?inclusive|inclusive|included)$/.test(t)) return 'Yes';
  if (/^(n|no|false|not all[- ]?inclusive|not inclusive|rental|venue only|a la carte|à la carte)$/.test(t)) return 'No';
  return s;
}

/* ── Dates available ──
   The specific dates a venue says it has open, kept as a sorted list of
   "YYYY-MM-DD" (`availableDates`), apart from the free-text Availability. */
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
export function normalizeDateList(v) {
  const list = Array.isArray(v) ? v : [];
  return [...new Set(list.map(str).filter((d) => ISO_DATE.test(d) && !isNaN(new Date(`${d}T00:00:00`))))].sort();
}
// "2027-06-12" → "Sat, Jun 12, 2027": the weekday matters for a wedding date.
export function formatAvailableDate(iso) {
  const [y, m, d] = String(iso).split('-').map(Number);
  const t = new Date(y, m - 1, d);
  return isNaN(t) ? '' : t.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });
}
export const formatDateList = (list) => normalizeDateList(list).map(formatAvailableDate).join('; ');

export function normalizeVenue(v, { id } = {}) {
  const out = { id: str(v?.id) || id || newVenueId() };
  for (const k of TEXT_KEYS) out[k] = str(v?.[k]);
  out.email = out.email.toLowerCase();
  // The venue's Google Maps link, pasted in or saved by an import from Maps.
  out.mapsUrl = cleanMapsUrl(v?.mapsUrl);
  out.allInclusive = normalizeAllInclusive(v?.allInclusive);
  for (const k of MONEY_KEYS) out[k] = cleanMoney(v?.[k]);
  // A venue saved before the ranges existed gets them from what it had: the
  // separate venue-price and per-plate notes, else the pricing text. Only
  // then — once the range cells are saved, a cleared cell stays cleared.
  if (v && MONEY_KEYS.every((k) => v[k] === undefined)) {
    const perPlate = str(v.perPlate);
    const from = [str(v.venueFee), perPlate && (/per|\/|pp/i.test(perPlate) ? perPlate : `${perPlate} per person`)].filter(Boolean).join(' ; ') || str(v.price);
    Object.assign(out, rangesFromText(from));
  }
  out.status = VENUE_STATUSES.includes(v?.status) ? v.status : 'Researching';
  out.lastContactDate = /^\d{4}-\d{2}-\d{2}$/.test(str(v?.lastContactDate)) ? str(v.lastContactDate) : '';
  // Each status the venue has had and the day it moved there, oldest first
  // (stampStatusChanges adds them). A venue saved before this was kept has
  // none until its status next changes.
  out.statusHistory = normalizeStatusHistory(v?.statusHistory);
  out.availableDates = normalizeDateList(v?.availableDates);
  out.threadIds = [...new Set((Array.isArray(v?.threadIds) ? v.threadIds : []).map(str).filter(Boolean))];
  out.source = v?.source === 'gmail' ? 'gmail' : 'manual';
  // Starred to keep at the top of the table, and the values of the columns
  // added by hand (lib/venueTable.js), by column key.
  out.starred = v?.starred === true;
  // Hidden from the table (the first column's button), not deleted: a scan
  // still keeps it up to date, and the column's filter shows it again.
  out.hidden = v?.hidden === true;
  // Tagged as a place to go and see in person (the flag in the first column).
  // The couple's own shortlist, apart from the status: a scan never sets or
  // clears it.
  out.toVisit = v?.toVisit === true;
  // Marked as reached out to (the tick in the first column), and the day it
  // was marked. Yours to set: a scan never sets or clears it.
  out.reachedOut = v?.reachedOut === true;
  out.reachedOutDate = out.reachedOut && /^\d{4}-\d{2}-\d{2}$/.test(str(v?.reachedOutDate)) ? str(v.reachedOutDate) : '';
  // How: 'email', 'website' (their contact form), or '' when it wasn't said.
  out.reachedOutVia = out.reachedOut && REACH_VIAS.some((x) => x.key === v?.reachedOutVia) ? v.reachedOutVia : '';
  // Which of the couple's locations it's in, when picked by hand (an id from
  // weddingVenueAreas, or '__none'); blank means matched from the address.
  out.area = str(v?.area);
  // Why it was marked Not a fit — checked off from a shared list
  // (lib/venueNoFit.js). Kept if the status moves on, in case it comes back.
  out.noFitReasons = normalizeReasonList(v?.noFitReasons);
  // Free-form notes on why, typed under the checkboxes. Line breaks kept.
  out.noFitNotes = typeof v?.noFitNotes === 'string' ? v.noFitNotes.replace(/\r\n?/g, '\n').trim().slice(0, 2000) : '';
  out.custom = {};
  if (v?.custom && typeof v.custom === 'object') {
    for (const [k, val] of Object.entries(v.custom)) if (/^c_[a-z0-9]+$/.test(k) && str(val)) out.custom[k] = str(val);
  }
  // What the last scan wrote into each cell, so a newer email can tell a
  // scanned value (fine to update) from one typed over it (left alone).
  out.scanned = {};
  if (v?.scanned && typeof v.scanned === 'object') {
    for (const [k, val] of Object.entries(v.scanned)) if ([...TEXT_KEYS, ...MONEY_KEYS].includes(k) && typeof val === 'string') out.scanned[k] = val;
  }
  return out;
}

/* ── When the status changed ──
   `statusHistory: [{ status, date: 'YYYY-MM-DD' }]`, oldest first. */
const YMD = /^\d{4}-\d{2}-\d{2}$/;
export function normalizeStatusHistory(raw) {
  const out = [];
  for (const h of Array.isArray(raw) ? raw : []) {
    if (!h || !VENUE_STATUSES.includes(h.status) || !YMD.test(str(h.date))) continue;
    out.push({ status: h.status, date: str(h.date) });
  }
  return out.slice(-50);
}

// The day the venue moved to the status it has now ('' when not known).
export function statusSince(v) {
  const last = v?.statusHistory?.[v.statusHistory.length - 1];
  return last && last.status === v.status ? last.date : '';
}

/* The list about to be saved, with today's date on every venue whose status
   differs from the saved one — and on a venue new to the list, its starting
   status. `prev` is the list as saved. A venue already stamped with the
   status it has keeps its date. */
export function stampStatusChanges(prev, next, today = ymd(new Date())) {
  const before = new Map((Array.isArray(prev) ? prev : []).map((v) => [v?.id, v]));
  return (Array.isArray(next) ? next : []).map((v) => {
    if (!v || !VENUE_STATUSES.includes(v.status)) return v;
    const old = before.get(v.id);
    if (old && old.status === v.status) return v;
    const history = normalizeStatusHistory(v.statusHistory);
    if (history[history.length - 1]?.status === v.status) return v;
    return { ...v, statusHistory: [...history, { status: v.status, date: today }].slice(-50) };
  });
}

// A date in the history corrected by hand.
export function withStatusDate(v, index, date) {
  if (!YMD.test(str(date))) return v;
  const history = normalizeStatusHistory(v.statusHistory);
  if (!history[index]) return v;
  history[index] = { ...history[index], date: str(date) };
  return { ...v, statusHistory: history };
}

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/* A venue marked (or unmarked) as reached out to. Marking stamps the day —
   unless it already has one — and moves a venue that was only being
   researched on to Inquired, since that is what reaching out is. Unmarking
   clears the day and puts an Inquired venue back to Researching; any later
   status (Replied, Toured, Not a fit…) is left alone either way. */
export function withReachedOut(v, on, today = ymd(new Date()), via) {
  if (on) {
    return {
      ...v, reachedOut: true, reachedOutDate: (v.reachedOut && v.reachedOutDate) || today,
      // How it was done, when said; otherwise whatever was already recorded.
      reachedOutVia: via !== undefined ? via : (v.reachedOut && v.reachedOutVia) || '',
      status: v.status === 'Researching' || !v.status ? 'Inquired' : v.status,
    };
  }
  return { ...v, reachedOut: false, reachedOutDate: '', reachedOutVia: '', status: v.status === 'Inquired' ? 'Researching' : v.status };
}

// "Emailed", "Via their website", or plain "Reached out" when how wasn't said.
export const reachedLabel = (v) => (!v?.reachedOut ? '' : REACH_VIAS.find((x) => x.key === v.reachedOutVia)?.label || 'Reached out');
// The same for a sheet: "Emailed" / "Website" / "Yes" / "No".
export const reachedCell = (v) => (!v?.reachedOut ? 'No' : v.reachedOutVia === 'email' ? 'Emailed' : v.reachedOutVia === 'website' ? 'Website' : 'Yes');

/* What a typed or pasted "reached out" value means: { on, via } — via
   undefined when it only says yes — or null when it says nothing we know. */
export function parseReachedOut(value) {
  const t = (value === true ? 'yes' : value === false ? 'no' : str(value)).toLowerCase().replace(/[.!]+$/, '');
  if (/^(n|no|false|0|not yet)$/.test(t)) return { on: false };
  if (/^(?:(?:by|via|over|through) )?e-?mail(?:ed)?$/.test(t)) return { on: true, via: 'email' };
  if (/^(?:(?:by|via|on|through) )?(?:(?:their|the) )?(?:web ?site|web|(?:contact |web ?|inquiry |online )?form|online)$/.test(t)) return { on: true, via: 'website' };
  if (/^(y|yes|true|x|1|✓|✔|reached out|contacted|done)$/.test(t)) return { on: true };
  return null;
}

export function newVenueId() {
  return `venue-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

// "The Foundry at Huntington, LLC" and "the foundry" are the same place.
export function venueNameKey(name) {
  return str(name).toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\b(the|llc|inc|co|events?|venue|weddings?)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/* Each venue on the Venues tab → its status, keyed by venueNameKey so
   another list of the same venues (the ones priced on the Budget tab) can
   look it up by name. Hidden venues count too. The first venue of a name wins. */
export function statusesByVenueName(venues) {
  const out = new Map();
  for (const v of Array.isArray(venues) ? venues : []) {
    const key = venueNameKey(v?.name);
    if (key && !out.has(key)) out.set(key, VENUE_STATUSES.includes(v.status) ? v.status : 'Researching');
  }
  return out;
}

// One name looked up in that map: its status, or null for a venue not on the Venues tab.
export const statusForName = (map, name) => map?.get(venueNameKey(name)) ?? null;

/* The venues priced on the Budget tab's cost comparison (the saved plan's
   venueQuotes), as a set of venueNameKeys — so the Venues tab can mark the
   ones that are in it, matched by name the same way as above. */
export function budgetVenueKeys(plan) {
  const quotes = Array.isArray(plan?.venueQuotes) ? plan.venueQuotes : [];
  return new Set(quotes.map((q) => venueNameKey(q?.name)).filter(Boolean));
}

// A free mail domain says nothing about which venue it is, so only the exact
// address counts there. A listing site relays every venue's leads from the
// same few addresses, so not even that.
const FREE_DOMAINS = new Set(['gmail.com', 'yahoo.com', 'hotmail.com', 'outlook.com', 'aol.com', 'icloud.com', 'me.com']);
const LISTING_DOMAINS = new Set(['theknot.com', 'weddingwire.com', 'zola.com', 'herecomestheguide.com', 'tripleseat.com',
  'honeybook.com', 'perfectvenue.com', 'weddingspot.com', 'peerspace.com']);
const domainOf = (email) => str(email).toLowerCase().split('@')[1] || '';
const isListing = (d) => [...LISTING_DOMAINS].some((l) => d === l || d.endsWith(`.${l}`));

// Two records are one venue when the names match, or they share the venue's
// own email address or company email domain.
export function sameVenue(a, b) {
  const ka = venueNameKey(a?.name);
  const kb = venueNameKey(b?.name);
  if (ka && kb && (ka === kb || (ka.length >= 6 && kb.length >= 6 && (ka.includes(kb) || kb.includes(ka))))) return true;
  const ea = str(a?.email).toLowerCase();
  const eb = str(b?.email).toLowerCase();
  if (!ea || !eb) return false;
  const da = domainOf(ea);
  if (isListing(da)) return false;
  if (ea === eb) return true;
  return !FREE_DOMAINS.has(da) && da === domainOf(eb);
}

const statusRank = (s) => VENUE_STATUSES.indexOf(s);
// "Not a fit" can come at any point, so it isn't "further" than Booked by rank —
// but a scan saying a venue declined does replace an earlier stage.
function laterStatus(current, scanned) {
  if (!VENUE_STATUSES.includes(scanned)) return current;
  if (current === 'Booked' || current === 'Not a fit') return current;
  if (scanned === 'Not a fit') return scanned;
  return statusRank(scanned) > statusRank(current) ? scanned : current;
}

// A venue as a scan (or a dropped email) found it: tidied, fillers cleared.
const SCAN_KEYS = [...TEXT_KEYS, ...MONEY_KEYS];
function scannedVenue(raw) {
  const found = normalizeVenue({ ...raw, source: 'gmail' });
  for (const k of SCAN_KEYS) if (isFiller(found[k])) found[k] = '';
  return found;
}

// A found venue that isn't on the list yet, remembering what the scan wrote.
const asNewVenue = (found) => ({ ...found, scanned: Object.fromEntries(SCAN_KEYS.filter((k) => found[k]).map((k) => [k, found[k]])) });

/* What one found venue does to the saved one it matches: blank cells take
   what was found, the status moves forward, and when the email is newer its
   details replace older scanned ones — never ones typed over them. */
function foldVenue(cur, found) {
  const next = { ...cur, scanned: { ...cur.scanned } };
  const take = (k) => { next[k] = found[k]; next.scanned[k] = found[k]; };
  // Blank cells (or ones a scan left a filler in) take what was found.
  for (const k of SCAN_KEYS) if ((!next[k] || isFiller(next[k])) && found[k]) take(k);
  next.status = laterStatus(cur.status, found.status);
  if (found.lastContactDate > (cur.lastContactDate || '')) {
    // A newer email's details replace older scanned ones, never typed ones.
    for (const k of SCAN_UPDATABLE) {
      if (found[k] && found[k] !== next[k] && cur.scanned?.[k] !== undefined && cur[k] === cur.scanned[k]) take(k);
    }
    next.lastContactDate = found.lastContactDate;
    // A newer email's next step and summary are the current ones.
    if (found.nextStep && cur.source === 'gmail') next.nextStep = found.nextStep;
    if (found.summary) next.summary = found.summary;
  }
  next.threadIds = [...new Set([...cur.threadIds, ...found.threadIds])];
  return next;
}

/* Fold scan results into the saved list. Returns the new list and the names
   added and updated, for the message after a scan. */
export function mergeScannedVenues(existing, scanned, dismissed = []) {
  const list = (Array.isArray(existing) ? existing : []).map((v) => normalizeVenue(v));
  const gone = new Set((dismissed || []).map(venueNameKey).filter(Boolean));
  const added = [];
  const updated = [];
  for (const raw of Array.isArray(scanned) ? scanned : []) {
    const found = scannedVenue(raw);
    if (!found.name) continue;
    if (gone.has(venueNameKey(found.name))) continue;
    const at = list.findIndex((v) => sameVenue(v, found));
    if (at < 0) {
      list.push(asNewVenue(found));
      added.push(found.name);
      continue;
    }
    const cur = list[at];
    const next = foldVenue(cur, found);
    if (JSON.stringify(next) !== JSON.stringify(cur)) {
      list[at] = next;
      updated.push(next.name);
    }
  }
  return { list, added, updated };
}

/* ── One email dropped onto the page ──
   The same fold as a scan, but the user picks which saved venue the email
   is about (the one it matches, to start with) or adds it as a new one, and
   sees what will change first. A venue that was deleted is matched like any
   other name: dropping its email on purpose brings it back. */

// The saved venue a found one is about, if any.
export function matchVenue(list, raw) {
  const found = scannedVenue(raw);
  return (Array.isArray(list) ? list : []).find((v) => sameVenue(v, found)) || null;
}

const CHANGE_FIELDS = [...VENUE_FIELDS.filter((f) => f.key !== 'availableDates'), { key: 'summary', label: 'Summary' }];
const shown = (k, v) => (k === 'lastContactDate' ? v || '' : String(v ?? ''));

/* What dropping this email onto `target` (a saved venue, or null for a new
   one) would do: the venue as it would be saved, and the cells that change
   — { key, label, from, to }. */
export function planEmailVenue(raw, target = null) {
  const found = scannedVenue(raw);
  const cur = target ? normalizeVenue(target) : null;
  const next = cur ? foldVenue(cur, found) : asNewVenue({ ...found, status: VENUE_STATUSES.includes(raw?.status) ? found.status : 'Replied' });
  const changes = CHANGE_FIELDS
    .map(({ key, label }) => ({ key, label, from: cur ? shown(key, cur[key]) : '', to: shown(key, next[key]) }))
    .filter((c) => c.to !== c.from && (cur || c.to));
  return { venue: next, changes };
}

// The list with the planned venue saved in place of `targetId` (or added).
export function applyEmailVenue(list, raw, targetId = '') {
  const saved = (Array.isArray(list) ? list : []).map((v) => normalizeVenue(v));
  const at = targetId ? saved.findIndex((v) => v.id === targetId) : -1;
  const { venue, changes } = planEmailVenue(raw, at < 0 ? null : saved[at]);
  if (at < 0) saved.push(venue);
  else saved[at] = venue;
  return { list: saved, venue, changes, added: at < 0 };
}

// Newest contact first; venues with no date after, by name.
export function sortVenues(list) {
  return [...(list || [])].sort((a, b) => {
    const d = (b.lastContactDate || '').localeCompare(a.lastContactDate || '');
    return d || (a.name || '').localeCompare(b.name || '');
  });
}

// Gmail can't route an encoded address in the /mail/u/<n>/ slot (it 404s), so
// pick the account with ?authuser=, which also prompts sign-in if needed.
function gmailBase(account) {
  return account
    ? `https://mail.google.com/mail/?authuser=${encodeURIComponent(account)}`
    : 'https://mail.google.com/mail/u/0/';
}

export function gmailThreadUrl(threadId, account) {
  return `${gmailBase(account)}#all/${encodeURIComponent(threadId)}`;
}

export function gmailDraftsUrl(account) {
  return `${gmailBase(account)}#drafts`;
}
