/* global process */
// How many texts each Reach Out person has sent you, by day, for the signed-in
// user: { counts: { contactId: { 'YYYY-MM-DD': n } } }. Counted by
// api/text-received.js into users/{uid}/textCounts/{year}, which only the server
// reads and writes. This year and the two before cover the page's 24 months.
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

if (!getApps().length) {
  const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || '{}');
  if (sa.project_id) initializeApp({ credential: cert(sa) });
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Use GET' });
  let uid;
  try {
    uid = (await getAuth().verifyIdToken(String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''))).uid;
  } catch {
    return res.status(401).json({ error: 'Sign in again' });
  }
  try {
    // Ahead by a day in UTC on New Year's Eve, so a year further back is read.
    const year = new Date().getUTCFullYear();
    const docs = await Promise.all([year, year - 1, year - 2, year - 3].map((y) => getFirestore().doc(`users/${uid}/textCounts/${y}`).get()));
    const counts = {};
    for (const d of docs) {
      for (const [id, days] of Object.entries((d.exists && d.data()) || {})) counts[id] = { ...counts[id], ...days };
    }
    return res.status(200).json({ counts });
  } catch (err) {
    console.error('text-trends', err);
    return res.status(500).json({ error: 'Something went wrong' });
  }
}
