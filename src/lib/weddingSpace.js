// Finding — and, the first time, making — the shared wedding a person works
// on (see weddingSpaceCore.js for where it lives and why).
import {
  collection, doc, getDoc, getDocFromServer, getDocsFromServer, runTransaction, serverTimestamp, setDoc, deleteDoc, writeBatch,
} from 'firebase/firestore';
import { db } from '../firebase';
import { GUEST_COLLECTIONS, STORE_FLAG } from './weddingGuestSave';
import {
  WEDDINGS, MOVED_FLAG, weddingFieldsOf, hasWeddingData, pickSpace, normEmail, cleanEditors, stableJson, merge3,
} from './weddingSpaceCore';

import { OWNER_EMAIL } from './pagePrivacy';

/* Who the owner's wedding is shared with from the moment it moves — asked
   for when sharing was added; the Wedding page's sharing bar changes it. */
export const INITIAL_EDITORS = { [OWNER_EMAIL]: ['joannejyseo@gmail.com'] };

const SHARED_KEY = (uid) => `rally.weddingShared.${uid}`;
const rememberShared = (uid, id) => {
  try { if (id) localStorage.setItem(SHARED_KEY(uid), id); else localStorage.removeItem(SHARED_KEY(uid)); } catch { /* private window */ }
};
const rememberedShared = (uid) => {
  try { return localStorage.getItem(SHARED_KEY(uid)) || ''; } catch { return ''; }
};

/* The wedding shared with this person, by their (verified) email: its id,
   '' when there's definitely none, or null when it couldn't be checked and
   nothing is remembered (offline on a new device) — not the same as none. */
async function sharedWeddingId(user) {
  const email = normEmail(user?.email);
  if (!email || !user.emailVerified) return '';
  try {
    const snap = await getDoc(doc(db, 'weddingShares', email));
    const id = snap.exists() ? String(snap.data()?.weddingId || '') : '';
    rememberShared(user.uid, id);
    return id;
  } catch {
    // Offline, or the rules aren't published: go by what we last knew.
    return rememberedShared(user.uid) || null;
  }
}

/* Copies the owner's wedding off their user document onto weddings/{uid}.
   Each step is checked; nothing switches over unless all of it worked, so a
   failure leaves everything exactly where it was. Returns { moved, reason }. */
export async function moveWeddingToSpace(user) {
  const uid = user.uid;
  const userRef = doc(db, 'users', uid);
  const wedRef = doc(db, WEDDINGS, uid);
  let data;
  try {
    data = (await getDocFromServer(userRef)).data() || {};
  } catch (err) {
    return { moved: false, reason: err?.code === 'unavailable' ? 'offline' : (err?.message || 'read failed') };
  }
  if (data[MOVED_FLAG]) return { moved: false, reason: 'already' };
  if (!hasWeddingData(data)) return { moved: false, reason: 'empty' };
  const fields = weddingFieldsOf(data);
  try {
    await setDoc(wedRef, {
      ...fields,
      owner: uid,
      ownerEmail: normEmail(user.email),
      editors: [],
      createdAt: serverTimestamp(),
    });
    // The guest lists, one document per guest, when that's how they're kept.
    if (data[STORE_FLAG] === 'docs') {
      for (const name of Object.values(GUEST_COLLECTIONS)) {
        const from = await getDocsFromServer(collection(db, 'users', uid, name));
        const docs = from.docs;
        for (let i = 0; i < docs.length; i += 400) {
          const batch = writeBatch(db);
          for (const d of docs.slice(i, i + 400)) batch.set(doc(db, WEDDINGS, uid, name, d.id), d.data());
          await batch.commit();
        }
        const back = await getDocsFromServer(collection(db, WEDDINGS, uid, name));
        const want = new Map(docs.map((d) => [d.id, stableJson(d.data())]));
        if (back.size !== docs.length || back.docs.some((d) => want.get(d.id) !== stableJson(d.data()))) {
          return { moved: false, reason: 'the guest copy did not match' };
        }
      }
    }
  } catch (err) {
    return { moved: false, reason: err?.code === 'permission-denied' ? 'rules' : (err?.message || 'copy failed') };
  }
  // Switch over only if the wedding didn't change while it was being copied.
  try {
    return await runTransaction(db, async (tx) => {
      const now = (await tx.get(userRef)).data() || {};
      if (now[MOVED_FLAG]) return { moved: false, reason: 'already' };
      if (stableJson(weddingFieldsOf(now)) !== stableJson(fields)) return { moved: false, reason: 'changed while copying' };
      tx.set(wedRef, { migratedAt: serverTimestamp() }, { merge: true });
      tx.set(userRef, { [MOVED_FLAG]: `${WEDDINGS}/${uid}` }, { merge: true });
      return { moved: true };
    });
  } catch (err) {
    return { moved: false, reason: err?.message || 'switch failed' };
  }
}

/* Which wedding this person works on: { id, role, path, ref }.
     role 'owner'  — their own, shared-capable wedding (weddings/{uid})
          'editor' — someone else's, shared with them
          'legacy' — their own user document, as before (rules not published
                     yet, offline before the first move, or no wedding at all) */
export async function resolveWeddingSpace(user, { move = true } = {}) {
  const uid = user.uid;
  let own = {};
  try { own = (await getDoc(doc(db, 'users', uid))).data() || {}; } catch { own = {}; }
  // A wedding shared with this person comes first: someone opening the one
  // they were invited to must never end up in an empty one of their own —
  // nor have a stray wedding field on their own account moved into one.
  let sharedKnown = true;
  if (!own[MOVED_FLAG]) {
    const sharedId = await sharedWeddingId(user);
    if (sharedId && sharedId !== uid) {
      const space = pickSpace(uid, {}, sharedId);
      return { ...space, ref: doc(db, ...space.path) };
    }
    sharedKnown = sharedId !== null;
  }
  // Moving a wedding is only ever its owner's first visit — the account it
  // was built on — and only once it's certain nothing is shared with them.
  const isWeddingOwner = Object.prototype.hasOwnProperty.call(INITIAL_EDITORS, normEmail(user.email));
  if (!own[MOVED_FLAG] && move && sharedKnown && isWeddingOwner && hasWeddingData(own)) {
    const r = await moveWeddingToSpace(user);
    if (r.moved) {
      own = { ...own, [MOVED_FLAG]: `${WEDDINGS}/${uid}` };
      const first = INITIAL_EDITORS[normEmail(user.email)];
      if (first?.length) await setWeddingEditors(user, first, []).catch((err) => console.warn('Sharing the wedding failed:', err.message));
    }
    else if (!['rules', 'empty', 'already', 'offline'].includes(r.reason)) console.warn('Wedding not moved to its shared space:', r.reason);
  }
  const space = pickSpace(uid, own, '');
  return { ...space, ref: doc(db, ...space.path) };
}

/* The owner's sharing: who can edit, written to the wedding and to each
   person's pointer (weddingShares/{email}) so their page can find it. */
export async function setWeddingEditors(user, emails, previous = []) {
  const uid = user.uid;
  const next = cleanEditors(emails, user.email);
  await setDoc(doc(db, WEDDINGS, uid), { editors: next }, { merge: true });
  for (const e of next) await setDoc(doc(db, 'weddingShares', e), { weddingId: uid, owner: uid, ownerEmail: normEmail(user.email), at: serverTimestamp() });
  for (const e of cleanEditors(previous)) if (!next.includes(e)) await deleteDoc(doc(db, 'weddingShares', e)).catch(() => {});
  return next;
}

/* Saves wedding fields without wiping out what someone else saved meanwhile
   (merge3, weddingSpaceCore.js). `patch` is { field: value as wanted };
   `base` is { field: the value the screen was built on }. Each field in
   `base` is merged into what's stored now, in one transaction; a field with
   no base is written as given. Offline (a transaction needs the server) it
   falls back to a plain write, as before, which the local cache holds until
   it can be sent. Returns what was written. */
export async function saveWeddingFields(ref, patch, base = {}) {
  try {
    return await runTransaction(db, async (tx) => {
      const current = (await tx.get(ref)).data() || {};
      const out = {};
      for (const [k, v] of Object.entries(patch)) {
        out[k] = Object.prototype.hasOwnProperty.call(base, k) ? merge3(base[k], v, current[k]) : v;
      }
      // Each field replaced whole: the merge above already decided its contents,
      // and a deep merge here would bring back keys this save removed.
      tx.set(ref, out, { mergeFields: Object.keys(out) });
      return out;
    });
  } catch (err) {
    if (err?.code !== 'unavailable' && err?.code !== 'failed-precondition') throw err;
    await setDoc(ref, patch, { merge: true });
    return patch;
  }
}
