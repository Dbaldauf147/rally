// Exports the PTO page's time off as date ranges, so Prep Day can switch its
// habits' PTO mode on for those days. Auth is the shared secret (?key= matched
// to PLANS_EXPORT_KEY), same as plans-export.js / reachout-export.js.
//
// GET ?key=…[&from=YYYY-MM-DD][&today=YYYY-MM-DD][&email=…]
//   → { ranges: [{ id, start, end, label }], year?: { year, total, taken, … } | null }
// `from` drops ranges that ended before it. `today` (the caller's local day) adds
// that year's totals, for Prep Day's Goals page. See lib/ptoExport.js.
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { ptoRanges, ptoYear } from '../lib/ptoExport.js';

if (!getApps().length) {
  const sa = JSON.parse(globalThis.process?.env?.FIREBASE_SERVICE_ACCOUNT || '{}');
  if (sa.project_id) {
    initializeApp({ credential: cert(sa) });
  }
}

const DEFAULT_EMAIL = 'baldaufdan@gmail.com';

export default async function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const expectedKey = globalThis.process?.env?.PLANS_EXPORT_KEY;
  if (!expectedKey) {
    return res.status(200).json({ skipped: true, reason: 'No PLANS_EXPORT_KEY configured', ranges: [] });
  }
  if ((req.query?.key || '').toString().trim() !== expectedKey.trim()) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  let from = (req.query?.from || '').toString().trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) from = '';
  const today = (req.query?.today || '').toString().trim();
  const wantsYear = /^\d{4}-\d{2}-\d{2}$/.test(today) && !Number.isNaN(Date.parse(today));
  const email = (req.query?.email || DEFAULT_EMAIL).toString().trim().toLowerCase();

  try {
    const db = getFirestore();
    const ownerUid = (await getAuth().getUserByEmail(email)).uid;
    const snap = await db.collection('users').doc(ownerUid).get();
    const pto = snap.exists ? snap.data().pto : null;
    return res.status(200).json({ ranges: ptoRanges(pto, from), ...(wantsYear ? { year: ptoYear(pto, today) } : {}) });
  } catch (err) {
    // ok:false so a caller can tell "couldn't read" from "no PTO" and keep
    // what it already has rather than wiping it.
    return res.status(200).json({ ok: false, reason: err.message, ranges: [] });
  }
}
