// The shared wedding: one place the wedding tab's data lives, so the people
// planning it can all work on it. Pure — no Firebase — so it can be tested
// and used by both the browser (lib/weddingSpace.js) and the server
// (lib/weddingSpaceServer.js).
//
// Where it lives:
//   weddings/{ownerUid}                    every shared wedding field (below), plus
//                                          owner, ownerEmail, editors: [email], migratedAt
//   weddings/{ownerUid}/weddingGuests/*    the guest lists, one document per guest
//   weddings/{ownerUid}/weddingGuestsV2/*
//
// Before it existed all of this sat on the owner's user document
// (users/{uid}), which also holds the rest of their Rally data — and a
// Firestore rule can only share a whole document. So the owner's first visit
// copies the wedding fields across and marks the user document with
// `weddingMovedTo`; from then on everyone reads and writes the wedding
// document. Until the rules for `weddings` are published, the copy can't run
// and the page carries on with the user document exactly as before ("legacy").
//
// A few wedding fields belong to a person, not the wedding, and stay on each
// person's user document: their Gmail connection, whether their Friends list
// has been synced from the guests, and which of their friends they've hidden.

export const WEDDINGS = 'weddings';
export const MOVED_FLAG = 'weddingMovedTo';

/* Per person, never shared. */
export const PERSONAL_FIELDS = new Set(['weddingGmail', 'weddingFriendsSynced', 'weddingHiddenFriendIds', MOVED_FLAG]);

/* The fields that make up the wedding: every `wedding…` field but the personal ones. */
export const isWeddingField = (key) => typeof key === 'string' && /^wedding[A-Z]/.test(key) && !PERSONAL_FIELDS.has(key);

export function weddingFieldsOf(data) {
  const out = {};
  for (const [k, v] of Object.entries(data && typeof data === 'object' ? data : {})) {
    if (isWeddingField(k) && v !== undefined) out[k] = v;
  }
  return out;
}

export const hasWeddingData = (data) => Object.keys(weddingFieldsOf(data)).length > 0;

export const normEmail = (e) => String(e || '').trim().toLowerCase();
const EMAIL = /^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/;
export const isEmail = (e) => EMAIL.test(normEmail(e));

/* An editors list as stored: lower-case, valid, no repeats, not the owner. */
export function cleanEditors(list, ownerEmail = '') {
  const owner = normEmail(ownerEmail);
  const out = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const e = normEmail(raw);
    if (isEmail(e) && e !== owner && !out.includes(e)) out.push(e);
  }
  return out;
}

/* Which wedding a person works on, from what's known about them:
     ownData   — their own user document (or {})
     sharedId  — id of a wedding whose editors include their email, if any
   Their own moved wedding wins; then one shared with them; then their own
   user document (legacy — also what someone with no wedding at all gets). */
export function pickSpace(uid, ownData, sharedId) {
  if (ownData && ownData[MOVED_FLAG]) return { id: uid, role: 'owner', path: [WEDDINGS, uid] };
  if (sharedId && sharedId !== uid) return { id: sharedId, role: 'editor', path: [WEDDINGS, sharedId] };
  return { id: uid, role: 'legacy', path: ['users', uid] };
}

/* The little of the owner's Friends list the wedding needs, for people who
   can't read that list: for each Friends contact a guest is linked to, its
   name and who it's linked to (couples). Nothing else about the contact. */
export function friendLinksFor(guestLists, friendsById) {
  const ids = new Set();
  for (const list of guestLists) for (const g of Array.isArray(list) ? list : []) if (g?.friendId) ids.add(g.friendId);
  const out = {};
  for (const id of [...ids].sort()) {
    const f = friendsById?.get?.(id);
    if (!f) continue;
    out[id] = { name: String(f.name || ''), linkedTo: f.linkedTo && f.linkedTo !== id ? String(f.linkedTo) : '' };
  }
  return out;
}

/* The same, back as a Map shaped like the Friends contacts it stands for. */
export function friendsFromLinks(links) {
  const m = new Map();
  for (const [id, v] of Object.entries(links && typeof links === 'object' ? links : {})) {
    m.set(id, { id, name: v?.name || '', linkedTo: v?.linkedTo || '' });
  }
  return m;
}

/* Stable text for "are these the same", key order ignored. */
export function stableJson(v) {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(',')}]`;
  if (v && typeof v === 'object') {
    if (typeof v.toMillis === 'function') return `T${v.toMillis()}`;
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableJson(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}

/* ── Two people editing at once ──

   Most of the wedding's fields (venues, checklist, timeline, budget, …) are
   saved whole. With two people working on it, a page saving the whole list
   it has would wipe out whatever the other person saved a moment before. So
   a save says what it started from (`base` — the value its screen was built
   on) and what it wants (`next`), and only its own changes are replayed on
   what's stored now (`current`):

     • anything it didn't touch is left as stored — including what the other
       person changed;
     • in a list of items with ids (venues, tasks, events…), its additions,
       removals and edits apply item by item and field by field; items the
       other person added stay, and ones they removed stay removed;
     • in a list of plain values (group names), its additions and removals
       apply; the other person's stay;
     • when both changed the very same value, this save's wins.

   When nothing else changed since `base` — the usual case — the result is
   exactly `next`. */
const eq = (a, b) => stableJson(a) === stableJson(b);
const isPlain = (v) => v && typeof v === 'object' && !Array.isArray(v) && typeof v.toMillis !== 'function';
const hasId = (v) => isPlain(v) && v.id !== undefined && v.id !== null && v.id !== '';
const idKey = (v) => String(v.id);

function mergeIdList(base, next, current) {
  const B = new Map(base.filter(hasId).map((v) => [idKey(v), v]));
  const N = new Set(next.filter(hasId).map(idKey));
  const C = new Map(current.filter(hasId).map((v) => [idKey(v), v]));
  const out = [];
  for (const n of next) {
    if (!hasId(n)) { out.push(n); continue; }
    const id = idKey(n);
    if (!B.has(id)) { out.push(C.has(id) ? merge3(undefined, n, C.get(id)) : n); continue; } // mine, new
    if (!C.has(id)) continue; // removed by someone else meanwhile: stays removed
    out.push(merge3(B.get(id), n, C.get(id)));
  }
  for (const c of current) {
    if (!hasId(c)) continue;
    const id = idKey(c);
    if (N.has(id) || B.has(id)) continue; // mine already, or removed by me
    out.push(c); // added by someone else meanwhile
  }
  return out;
}

function mergeValueList(base, next, current) {
  const key = (v) => stableJson(v);
  const B = new Set(base.map(key));
  const C = new Set(current.map(key));
  const out = next.filter((v) => !B.has(key(v)) || C.has(key(v))); // keep mine, drop what others removed
  const have = new Set(out.map(key));
  for (const c of current) if (!B.has(key(c)) && !have.has(key(c))) { out.push(c); have.add(key(c)); }
  return out;
}

export function merge3(base, next, current) {
  if (eq(base, next)) return current === undefined ? next : current; // this save didn't touch it
  if (current === undefined || current === null || eq(base, current)) return next; // nobody else did
  if (Array.isArray(next) && Array.isArray(current)) {
    const b = Array.isArray(base) ? base : [];
    const idList = [...next, ...current].some(hasId) && [...next, ...current].every((v) => hasId(v) || !isPlain(v));
    if (idList) return mergeIdList(b, next, current);
    if ([...b, ...next, ...current].every((v) => v === null || typeof v !== 'object')) return mergeValueList(b, next, current);
    return next;
  }
  if (isPlain(next) && isPlain(current)) {
    const b = isPlain(base) ? base : {};
    const out = {};
    for (const k of new Set([...Object.keys(b), ...Object.keys(next), ...Object.keys(current)])) {
      if (k in b && !(k in next)) continue; // removed by this save
      const v = k in next ? merge3(b[k], next[k], current[k]) : current[k];
      if (v !== undefined) out[k] = v;
    }
    return out;
  }
  return next;
}
