// A year of Rally in numbers, for Prep Day's Year in Review page
// (GET ?year=YYYY → lib/yearReview.js rallyYear). Always the owner's own year:
// unlike the older exports there is no ?email=, so the shared key can't be used
// to read anyone else's. The key is PLANS_EXPORT_KEY, sent in the x-export-key
// header rather than the URL so it stays out of request logs.
import { timingSafeEqual } from 'node:crypto';
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { rallyYear, countsForReview, eventDaysInYear, etDay } from '../lib/yearReview.js';

if (!getApps().length) {
  const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || '{}');
  if (sa.project_id) initializeApp({ credential: cert(sa) });
}

const OWNER_EMAIL = 'baldaufdan@gmail.com';

function sameKey(got, expected) {
  const a = Buffer.from(String(got || '').trim());
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  res.setHeader('Cache-Control', 'no-store');

  const expected = (process.env.PLANS_EXPORT_KEY || '').trim();
  if (!expected) return res.status(503).json({ error: 'No PLANS_EXPORT_KEY configured' });
  if (!sameKey(req.headers?.['x-export-key'], expected)) return res.status(401).json({ error: 'Unauthorized' });

  const year = Number(req.query?.year);
  if (!Number.isInteger(year) || year < 2000 || year > 2100) return res.status(400).json({ error: 'year (YYYY) is required' });

  try {
    const db = getFirestore();
    const uid = (await getAuth().getUserByEmail(OWNER_EMAIL)).uid;
    const emailKey = OWNER_EMAIL.replace(/[.@#$/[\]]/g, '_');
    const col = db.collection('events');
    const [userSnap, ...snaps] = await Promise.all([
      db.collection('users').doc(uid).get(),
      col.where('createdBy', '==', uid).get(),
      col.where('memberUids', 'array-contains', uid).get(),
      col.where('memberUids', 'array-contains', emailKey).get(),
    ]);
    const byId = new Map();
    for (const snap of snaps) for (const d of snap.docs) byId.set(d.id, { ...d.data(), id: d.id });

    // Date votes say who came; read them only for events that will be counted.
    const events = await Promise.all([...byId.values()]
      .filter((ev) => countsForReview(ev, OWNER_EMAIL) && eventDaysInYear(ev, year))
      .map(async (ev) => {
        const opts = await col.doc(ev.id).collection('dateOptions').get();
        return { ...ev, dateOptions: opts.docs.map((o) => o.data()) };
      }));

    const user = userSnap.exists ? userSnap.data() : {};
    return res.status(200).json({
      year,
      ...rallyYear({
        events, reachOuts: user.reachOuts, pto: user.pto, year, today: etDay(new Date()),
        who: { uid, email: OWNER_EMAIL, emailKey },
      }),
    });
  } catch (err) {
    console.error('year-review failed:', err);
    return res.status(500).json({ error: err.message });
  }
}
