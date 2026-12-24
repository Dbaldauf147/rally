// Claiming gifts off Secret Santa wishlists (see src/lib/wishlistClaims.js).
//
//   • GET ?eventId=&me=                                     — { claimed: { [target]: [wishId] } }, for
//                                                             every list but `me`'s own.
//   • POST { eventId, me, target, wishId, token, on: true } — claim a gift. 409 when it is taken.
//   • POST { token, on: false }                             — undo the claim that token made.
//
// Nothing here says who claimed what: the claimer isn't stored, so there is
// nothing to give away. The wishlist page has no sign-in, so `me` is the name
// the visitor tapped — someone who pretends to be another guest can see the
// claims on their own list, as they could by asking that guest.
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { CLAIM_COLLECTION, claimDocId, claimsFor, checkClaim, checkClaimViewer, validClaimToken } from '../src/lib/wishlistClaims.js';

if (!getApps().length) {
  const sa = JSON.parse(globalThis.process?.env?.FIREBASE_SERVICE_ACCOUNT || '{}');
  if (sa.project_id) initializeApp({ credential: cert(sa) });
}

const str = (v, n = 200) => String(v ?? '').slice(0, n);
const ALREADY_EXISTS = 6; // gRPC status from create()

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  res.setHeader('Cache-Control', 'no-store');
  let db;
  try {
    db = getFirestore();
  } catch {
    return res.status(503).json({ error: 'Claiming isn’t set up on this deployment.' });
  }
  const claims = db.collection(CLAIM_COLLECTION);
  const src = (req.method === 'GET' ? req.query : req.body) || {};

  if (req.method === 'POST' && src.on === false) {
    if (validClaimToken(src.token)) {
      const q = await claims.where('token', '==', src.token).get();
      for (const d of q.docs) await claims.doc(d.id).delete();
    }
    return res.status(200).json({ claimed: false });
  }

  const eventId = str(src.eventId);
  const me = str(src.me);
  if (!eventId || eventId.includes('/')) return res.status(400).json({ error: 'eventId required' });
  const snap = await db.collection('events').doc(eventId).get();
  if (!snap.exists) return res.status(404).json({ error: 'Event not found' });
  const event = snap.data();

  if (req.method === 'GET') {
    const check = checkClaimViewer(event, me);
    if (!check.ok) return res.status(check.status).json({ error: check.error });
    const q = await claims.where('eventId', '==', eventId).get();
    return res.status(200).json({ claimed: claimsFor(me, q.docs.map((d) => d.data())) });
  }

  const target = str(src.target);
  const wishId = str(src.wishId);
  if (!validClaimToken(src.token)) return res.status(400).json({ error: 'token required' });
  const check = checkClaim(event, me, target, wishId);
  if (!check.ok) return res.status(check.status).json({ error: check.error });

  const ref = claims.doc(claimDocId(eventId, target, wishId));
  try {
    // create(), not set(): of two people tapping at once, only one gets it.
    await ref.create({ eventId, target, wishId, token: src.token, createdAt: FieldValue.serverTimestamp() });
  } catch (err) {
    if (err?.code !== ALREADY_EXISTS) throw err;
    // The same browser asking again (its first answer got lost) already has it.
    const existing = await ref.get();
    if (existing.data()?.token !== src.token) return res.status(409).json({ error: 'Someone else just claimed that one.' });
  }
  return res.status(200).json({ claimed: true });
}
