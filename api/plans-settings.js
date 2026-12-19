// Saves what the Plans page otherwise keeps only in the browser — the Google
// Calendar refresh token, which calendars are combined, and the Holidays list —
// so api/plans-grid-export.js can build the same grid without a browser open.
//
// POST, `Authorization: Bearer <Rally ID token>`, JSON body:
//   { refreshToken?, selectedIds, holidays? }  save (a missing refreshToken
//                                              keeps the one already saved)
//   { disconnect: true }                       forget it all
//
// Written to plansCalendarTokens/{uid}, a collection with no Firestore rule,
// so no client can read the token back. Only the owner account is accepted:
// the grid export reads that account alone, and a token nothing reads is a
// token that shouldn't be kept.
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { normalizeHoliday } from '../src/lib/holidayStore.js';

if (!getApps().length) {
  const sa = JSON.parse(globalThis.process.env.FIREBASE_SERVICE_ACCOUNT || '{}');
  if (sa.project_id) initializeApp({ credential: cert(sa) });
}

const OWNER_EMAIL = 'baldaufdan@gmail.com';

/** The body, tidied into what gets written. Exported for tests. */
export function cleanPlansSettings(body) {
  const b = body && typeof body === 'object' ? body : {};
  const out = {
    selectedIds: [...new Set((Array.isArray(b.selectedIds) ? b.selectedIds : [])
      .filter((x) => typeof x === 'string' && x && x.length <= 300))].slice(0, 50),
  };
  if (typeof b.refreshToken === 'string' && b.refreshToken.trim()) out.refreshToken = b.refreshToken.trim().slice(0, 2000);
  if (Array.isArray(b.holidays)) out.holidays = b.holidays.slice(0, 300).map(normalizeHoliday);
  return out;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*'); // the native app (capacitor://)
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
  if (req.method === 'OPTIONS') return res.status(204).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const token = (req.headers?.authorization || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return res.status(401).json({ error: 'Missing token' });
  let claims;
  try {
    claims = await getAuth().verifyIdToken(token);
  } catch {
    return res.status(401).json({ error: 'Invalid token' });
  }
  if ((claims.email || '').toLowerCase() !== OWNER_EMAIL) return res.status(200).json({ ok: true, skipped: 'not-owner' });

  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { body = {}; }
  }
  try {
    const ref = getFirestore().doc(`plansCalendarTokens/${claims.uid}`);
    if (body?.disconnect === true) {
      await ref.delete();
      return res.status(200).json({ ok: true, disconnected: true });
    }
    await ref.set({ ...cleanPlansSettings(body), updatedAt: FieldValue.serverTimestamp() }, { merge: true });
    return res.status(200).json({ ok: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
