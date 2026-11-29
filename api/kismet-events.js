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
// DELETE /api/kismet-events?board=<code>&eventId=<id> is Kismet saying the event was deleted
// there. Its Rally copies that aren't over yet are deleted too, the same way Rally's own Delete
// does it (the event doc goes). Past years stay: they're the record of what happened, with
// RSVPs and expenses on them. Answers { deleted: [ids], kept: n }; deleting what's already gone
// is a 200, so Kismet can retry until it hears back.
//
// An edit that moves the event into another year moves its upcoming Rally copy with it (status
// 'moved') rather than making a second one, and any other upcoming copy of the same Kismet event
// is removed as a stale duplicate — there is only ever one upcoming copy per Kismet event.
//
// Idempotent on `externalId` (Kismet sends one per board, event and year): a retry, or the daily
// resend Kismet does to make sure each year exists, finds the event it already made. The
// Kismet-owned fields — title, notes, place, dates — are only overwritten when Kismet's
// `revision` is newer than the one stored, so an edit made in Rally survives until the event is
// actually edited in Kismet. Switching sync off in Kismet deletes nothing here.
/* global process */
import { initializeApp, cert, getApps, getApp } from 'firebase-admin/app';
import { getFirestore, Timestamp, FieldValue } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { randomUUID } from 'node:crypto';
import { parseKismetEvent, rallyFieldsFor, isNotOver, kismetFieldsHash, DEFAULT_TIMEZONE } from '../lib/kismetEvent.js';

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

const cleanKey = (v) => String(v == null ? '' : v).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);

async function handleDelete(req, res, tz) {
  const board = cleanKey(req.query?.board);
  const eventId = cleanKey(req.query?.eventId);
  if (!board || !eventId) return res.status(400).json({ error: 'board and eventId are required' });

  const app = rallyApp();
  if (!app) return res.status(500).json({ error: 'Rally credentials are not configured' });
  const db = getFirestore(app);
  try {
    // Matched on what Kismet stamped, never on the title: a Rally event with the same name that
    // someone made by hand is not Kismet's to delete.
    const snap = await db.collection('events')
      .where('kismet.board', '==', board)
      .where('kismet.eventId', '==', eventId)
      .get();
    const deleted = [];
    let kept = 0;
    for (const d of snap.docs) {
      const data = d.data() || {};
      if (data.source !== 'kismet') continue;
      if (!isNotOver(data, new Date(), tz)) { kept++; continue; }
      await d.ref.delete();
      deleted.push(d.id);
    }
    return res.status(200).json({ deleted, kept });
  } catch (err) {
    return res.status(500).json({ error: `Could not delete: ${err.message}` });
  }
}

export default async function handler(req, res) {
  if (req.method !== 'POST' && req.method !== 'DELETE') {
    res.setHeader('Allow', 'POST, DELETE');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const expected = process.env.RALLY_KISMET_SECRET;
  if (!expected) return res.status(503).json({ error: 'Kismet sync is not configured' });
  if (!secretMatches(req.headers['x-kismet-secret'], expected)) {
    return res.status(401).json({ error: 'Bad Kismet secret' });
  }

  if (req.method === 'DELETE') return handleDelete(req, res, (process.env.RALLY_TIMEZONE || DEFAULT_TIMEZONE).trim());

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
  // What Kismet wrote, fingerprinted: an edit made here later shows up as a mismatch, and is sent
  // back to Kismet (lib/kismetPush.js). Taken from the stored values, so it matches what a later
  // read of the doc hashes to.
  fields.kismet = { ...f.kismet, syncedHash: kismetFieldsHash({ ...fields, date: f.start, endDate: f.end }) };

  try {
    const events = db.collection('events');
    const now = new Date();
    const existing = await events.where('externalId', '==', f.externalId).limit(1).get();

    // This Kismet event's other copies that aren't over yet. There should only ever be one
    // upcoming copy per Kismet event: the year can change under an edit (move the date past
    // today and the next occurrence is next year's), and keying on the year alone used to make a
    // second event while the first kept the old date. Matched on what Kismet stamped, never on
    // the title.
    let upcoming = [];
    if (f.kismet.board && f.kismet.eventId) {
      const same = await events
        .where('kismet.board', '==', f.kismet.board)
        .where('kismet.eventId', '==', f.kismet.eventId)
        .get();
      upcoming = same.docs.filter((d) => d.data()?.source === 'kismet' && isNotOver(d.data(), now, tz));
    }

    let snap = existing.empty ? null : existing.docs[0];
    // No copy for this year, but one still to come under another: an edit moved the event across
    // a year. Move that copy rather than make a second one, so the RSVPs on it come along.
    // The most recently edited one wins if there are several.
    let moved = false;
    if (!snap && upcoming.length) {
      snap = [...upcoming].sort((a, b) => (Number(b.data()?.kismet?.revision) || 0) - (Number(a.data()?.kismet?.revision) || 0))[0];
      moved = true;
    }
    // Any other upcoming copy is a stale duplicate of this one — left behind by the bug above —
    // so it goes. Past years are never in this list.
    const duplicates = upcoming.filter((d) => d.id !== snap?.id);
    const removeDuplicates = async () => {
      for (const d of duplicates) await d.ref.delete();
      return duplicates.length;
    };

    if (snap) {
      const data = snap.data() || {};
      const stored = Number(data.kismet?.revision) || 0;
      if (!moved && f.kismet.revision <= stored) {
        // Events made before `stage` was set sat in "Voting" with their date shown as TBD.
        // The daily resend is what repairs them; nothing else about an unchanged event is touched.
        const repair = data.stage ? null : { stage: 'finalized', updatedAt: FieldValue.serverTimestamp() };
        if (repair) await snap.ref.update(repair);
        const removed = await removeDuplicates();
        return res.status(200).json({
          id: snap.id, status: repair ? 'updated' : 'unchanged', removedDuplicates: removed, url: `${APP_URL}/event/${snap.id}`,
        });
      }
      await snap.ref.update({ ...fields, stage: data.stage || 'finalized', updatedAt: FieldValue.serverTimestamp() });
      const removed = await removeDuplicates();
      return res.status(200).json({
        id: snap.id, status: moved ? 'moved' : 'updated', removedDuplicates: removed, url: `${APP_URL}/event/${snap.id}`,
      });
    }

    // Shaped like an event created in the app (see src/hooks/useEvents.js createEvent), so
    // nothing downstream can tell it arrived from Kismet except the `source` it carries. An owner
    // without an account yet is keyed by email, the way Rally keys any such member — useEvents
    // queries that key too, and links it to the uid on their first sign-in.
    const ownerEmail = (process.env.RALLY_OWNER_EMAIL || DEFAULT_OWNER_EMAIL).trim();
    let owner = null;
    try { owner = await getAuth(app).getUserByEmail(ownerEmail); } catch { owner = null; }
    const key = owner?.uid || ownerEmail.replace(/[.@#$/[\]]/g, '_').toLowerCase();

    const ref = await events.add({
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
