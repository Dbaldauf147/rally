// Receives boat events from Kismet, the boat's own app, and keeps them as Rally events.
//
// Kismet lets an event be marked "add to Rally every year". Each year it posts that year's
// occurrence here, and it becomes an ordinary Rally event owned by RALLY_OWNER_EMAIL — with its
// own RSVPs, boat-day roster and expenses, separate from last year's.
//
// Like /api/split-expenses, this is a contract with a separate deployment that has no access to
// Rally's database, authenticated with a shared secret that lives only in the two deployments'
// env vars. It has its own secret rather than reusing RALLY_INGEST_SECRET, so a leak on either
// side can't post the other's kind of record.
//
//   RALLY_KISMET_SECRET       must match Kismet's copy
//   FIREBASE_SERVICE_ACCOUNT  Rally's own, already used by the other endpoints
//   RALLY_OWNER_EMAIL         whose events these are (defaults below)
//   RALLY_TIMEZONE            the boat's time zone (default America/New_York)
//
// Idempotent on `externalId` (Kismet sends one per board, event and year): a retry, or the daily
// resend Kismet does to make sure each year exists, finds the event it already made. The
// Kismet-owned fields — title, notes, place, dates — are only overwritten when Kismet's
// `revision` is newer than the one stored, so an edit made in Rally survives until the event is
// actually edited in Kismet. Deleting or switching off sync in Kismet never deletes anything here.
/* global process */
import { initializeApp, cert, getApps, getApp } from 'firebase-admin/app';
import { getFirestore, Timestamp, FieldValue } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { randomUUID } from 'node:crypto';
import { parseKismetEvent, rallyFieldsFor, DEFAULT_TIMEZONE } from '../lib/kismetEvent.js';

const DEFAULT_OWNER_EMAIL = 'baldaufdan@gmail.com';
const APP_URL = 'https://rally-seven-theta.vercel.app';

function rallyApp() {
  if (!getApps().some(a => a.name === '[DEFAULT]')) {
    const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || '{}');
    if (!sa.project_id) return null;
    initializeApp({ credential: cert(sa) });
  }
  return getApp();
}

// Constant time, so a wrong guess can't be narrowed down by how long the answer took.
function secretMatches(given, expected) {
  if (typeof given !== 'string' || typeof expected !== 'string') return false;
  if (given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < given.length; i++) diff |= given.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const expected = process.env.RALLY_KISMET_SECRET;
  if (!expected) return res.status(503).json({ error: 'Kismet sync is not configured' });
  if (!secretMatches(req.headers['x-kismet-secret'], expected)) {
    return res.status(401).json({ error: 'Bad Kismet secret' });
  }

  // The body is checked before credentials: a malformed post is the caller's problem whether
  // or not this deployment is wired up.
  const parsed = parseKismetEvent(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });

  const app = rallyApp();
  if (!app) return res.status(500).json({ error: 'Rally credentials are not configured' });
  const db = getFirestore(app);

  const tz = (process.env.RALLY_TIMEZONE || DEFAULT_TIMEZONE).trim();
  const f = rallyFieldsFor(parsed.value, tz);
  const fields = {
    title: f.title,
    description: f.description,
    location: f.location,
    date: Timestamp.fromDate(f.start),
    endDate: f.end ? Timestamp.fromDate(f.end) : null,
    allDay: f.allDay,
    dateTBD: false,
    source: f.source,
    externalId: f.externalId,
    kismet: f.kismet,
  };

  try {
    const existing = await db.collection('events')
      .where('externalId', '==', f.externalId)
      .limit(1)
      .get();

    if (!existing.empty) {
      const snap = existing.docs[0];
      const data = snap.data() || {};
      const stored = Number(data.kismet?.revision) || 0;
      if (f.kismet.revision <= stored) {
        // Events made before `stage` was set sat in "Voting" with their date shown as TBD.
        // The daily resend is what repairs them; nothing else about an unchanged event is touched.
        if (!data.stage) {
          await snap.ref.update({ stage: 'finalized', updatedAt: FieldValue.serverTimestamp() });
          return res.status(200).json({ id: snap.id, status: 'updated', url: `${APP_URL}/event/${snap.id}` });
        }
        return res.status(200).json({ id: snap.id, status: 'unchanged', url: `${APP_URL}/event/${snap.id}` });
      }
      await snap.ref.update({ ...fields, updatedAt: FieldValue.serverTimestamp() });
      return res.status(200).json({ id: snap.id, status: 'updated', url: `${APP_URL}/event/${snap.id}` });
    }

    // Shaped like an event created in the app (see src/hooks/useEvents.js createEvent), so
    // nothing downstream can tell it arrived from Kismet except the `source` it carries. An owner
    // without an account yet is keyed by email, the way Rally keys any such member — useEvents
    // queries that key too, and links it to the uid on their first sign-in.
    const ownerEmail = (process.env.RALLY_OWNER_EMAIL || DEFAULT_OWNER_EMAIL).trim();
    let owner = null;
    try { owner = await getAuth(app).getUserByEmail(ownerEmail); } catch { owner = null; }
    const key = owner?.uid || ownerEmail.replace(/[.@#$/[\]]/g, '_').toLowerCase();

    const ref = await db.collection('events').add({
      ...fields,
      // Its dates are settled — Kismet only sends events that have them — so it skips the
      // date-poll stages, the way a yearly event from the form does. Without this every surface
      // reads it as still being voted on and shows the date as TBD.
      stage: 'finalized',
      createdBy: key,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
      memberUids: [key],
      members: { [key]: { role: 'owner', rsvp: 'yes', name: owner?.displayName || ownerEmail } },
      visibility: 'private',
      shareToken: randomUUID().replace(/-/g, '').slice(0, 12),
    });
    return res.status(200).json({ id: ref.id, status: 'created', url: `${APP_URL}/event/${ref.id}` });
  } catch (err) {
    return res.status(500).json({ error: `Could not save the event: ${err.message}` });
  }
}
