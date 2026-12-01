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
