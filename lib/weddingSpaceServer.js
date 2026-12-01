// The server's half of the shared wedding (src/lib/weddingSpaceCore.js):
// which wedding a person works on, and its data. Kept outside api/ so Vercel
// doesn't route it.
import { getAuth } from 'firebase-admin/auth';
import { MOVED_FLAG, WEDDINGS, normEmail } from '../src/lib/weddingSpaceCore.js';

/* { id, role, base, ref, data, user } for `uid`:
     role 'owner'  — their wedding has moved to weddings/{uid}
          'editor' — someone else's wedding, shared with their (verified) email
          'legacy' — their own user document, as before the move
   `base` is the path the guest lists sit under. `email`: the person's
   verified address when the caller has it (a verified ID token); left out,
   it's looked up; '' skips the shared check (the daily jobs, which reach a
   shared wedding through its owner). `userData`: their user document, if
   already read. */
export async function weddingSpaceFor(db, uid, { email, userData } = {}) {
  const user = userData ?? ((await db.doc(`users/${uid}`).get()).data() || {});
  if (user[MOVED_FLAG]) {
    const ref = db.doc(`${WEDDINGS}/${uid}`);
    return { id: uid, role: 'owner', base: `${WEDDINGS}/${uid}`, ref, data: (await ref.get()).data() || {}, user };
  }
  let e = email === undefined ? null : normEmail(email);
  if (e === null) {
    try {
      const rec = await getAuth().getUser(uid);
      e = rec.emailVerified ? normEmail(rec.email) : '';
    } catch {
      e = '';
    }
  }
  if (e) {
    const share = (await db.doc(`weddingShares/${e}`).get()).data();
    if (share?.weddingId && share.weddingId !== uid) {
      const ref = db.doc(`${WEDDINGS}/${share.weddingId}`);
      const data = (await ref.get()).data();
      // The pointer alone isn't enough: the wedding itself has to list them.
      if (data && Array.isArray(data.editors) && data.editors.includes(e)) {
        return { id: share.weddingId, role: 'editor', base: `${WEDDINGS}/${share.weddingId}`, ref, data, user };
      }
    }
  }
  return { id: uid, role: 'legacy', base: `users/${uid}`, ref: db.doc(`users/${uid}`), data: user, user };
}

/* A verified ID token's address, for weddingSpaceFor. */
export const verifiedEmail = (decoded) => (decoded?.email_verified ? normEmail(decoded.email) : '');
