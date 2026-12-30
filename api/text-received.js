/* global process */
// Someone texted you: an iPhone Shortcuts automation POSTs here for each message
// that arrives, and the day is kept as when you last heard from them. Set up
// from the Reach Out page (src/components/TextLogSetup.jsx).
//
//   POST ?uid=…&token=…&tz=…   { "from": "<sender>" }
//
// Only the sender comes over, never the message. A sender who isn't on the Reach
// Out list isn't stored: just that the last text matched nobody.
//
// Kept on the user document as heardFrom.{contactId} = 'YYYY-MM-DD', apart from
// the reachOuts array, which the page writes whole and could write over.
// Hearing from someone doesn't count as reaching out to them. How many texts, by
// day, goes in users/{uid}/textCounts/{year}; api/text-trends.js reads it.
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { whoTexted, dayIn } from '../lib/heardFrom.js';

if (!getApps().length) {
  const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || '{}');
  if (sa.project_id) initializeApp({ credential: cert(sa) });
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  const { uid, token, tz } = req.query || {};
  if (typeof uid !== 'string' || !uid || uid.includes('/') || typeof token !== 'string' || !token) {
    return res.status(401).json({ error: 'This link is incomplete. Copy it again from the Reach Out page.' });
  }
  try {
    const ref = getFirestore().doc(`users/${uid}`);
    const snap = await ref.get();
    const user = snap.exists ? snap.data() : null;
    if (!user?.textLog?.token || user.textLog.token !== token) {
      return res.status(401).json({ error: 'This link no longer works. Copy it again from the Reach Out page.' });
    }
    const from = req.body?.from;
    if (typeof from !== 'string' || !from.trim()) return res.status(400).json({ error: 'No sender. Add a "from" field set to the message’s Sender.' });

    const friends = await getFirestore().collection(`users/${uid}/friends`).select('name', 'phone', 'email').get();
    const who = whoTexted(from.slice(0, 200), user.reachOuts, friends.docs.map((d) => ({ ...d.data(), id: d.id })));
    const day = dayIn(tz);
    const batch = getFirestore().batch();
    batch.set(ref, {
      textLog: { lastAt: Date.now(), lastMatched: !!who },
      ...(who ? { heardFrom: { [who.id]: day } } : {}),
    }, { merge: true });
    if (who) batch.set(getFirestore().doc(`users/${uid}/textCounts/${day.slice(0, 4)}`), { [who.id]: { [day]: FieldValue.increment(1) } }, { merge: true });
    await batch.commit();
    return res.status(200).json({ ok: true, logged: who ? who.name : null });
  } catch (err) {
    console.error('text-received', err);
    return res.status(500).json({ error: 'Something went wrong' });
  }
}
