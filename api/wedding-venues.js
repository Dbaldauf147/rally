/* global process */
// Wedding venues from Gmail. POST with the signed-in user's Firebase ID token
// (Authorization: Bearer …) and { action }:
//
//   connect     → { url }: Google's consent page for read-only Gmail access.
//                 The sign-in comes back through /api/google-callback (the
//                 redirect URI the Calendar connection already registered),
//                 which recognises it by its `gmail.<nonce>` state.
//   scan        → { venues, threadCount, account, ai }: reads the venue threads
//                 since the last scan (or two years, with { full: true }).
//                 `ai` is null, or { error, threads } when the AI reader could
//                 not be used and those threads came back as basic rows.
//   disconnect  → revokes the token and forgets the connection.
//   draftOutreach → { to, subject, body, threadId: '', templateId, templates, … }
//                 for { venueId, templateId? }: a new email to the venue —
//                 one of the saved drafts (the first, with no templateId)
//                 filled in for it, to the venue's address. Nothing is saved
//                 to Gmail yet. (`draftReply` is the old name, kept so a page
//                 still open from before this change keeps working.)
//   readEmail   → { venues, threadId, from, ai } for { text?, url?, subject? }:
//                 one email dragged (or pasted) onto the Venues page, read by
//                 the same AI reader as a scan. With enough text it's read as
//                 it is (`from: 'text'`); with only a Gmail link or a subject,
//                 that thread is fetched from the linked inbox (`from:
//                 'gmail'`). Nothing is saved: the page shows what was found
//                 and the user decides what to update. When the AI reader
//                 can't be used, `ai` is { error } and the venue is a basic
//                 read of what the email says outright (basicEmailVenue).
//   saveDraft   → { draftId } for { to, subject, body, threadId?, inReplyTo?,
//                 references? }: a Gmail draft (never sent) in that thread.
//                 Needs the compose scope; without it, 409 needs_compose.
//
// GET is the daily scheduled scan (Vercel Cron, see vercel.json): every
// linked inbox whose `weddingGmail.autoScan` isn't switched off is scanned at
// 9 AM Eastern, and what it finds is folded into the saved venue list here on
// the server — the same merge the page does after a manual scan.
//
// The Gmail refresh token never reaches the browser: it lives in
// weddingGmailTokens/{uid}, a collection with no Firestore rule, so only this
// server (Admin SDK) can read it. The user doc only says which inbox is linked.
import { randomBytes } from 'node:crypto';
import { getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { aiFailureDetail, aiFailureReason, basicEmailVenue, findThread, gmailRefFromUrl, readEmail, refreshAccessToken, scanInbox, threadText } from '../lib/weddingVenueScan.js';
import { GMAIL_SCOPES } from '../lib/weddingGmailAuth.js';
import { buildRawEmail, createDraft } from '../lib/weddingVenueDraft.js';
import { draftOf, fillTemplate, replySettingsFor, subjectOf, templateOf } from '../src/lib/weddingVenueReply.js';
import { mergeScannedVenues, normalizeVenue, stampStatusChanges } from '../src/lib/weddingVenues.js';
import { weddingSpaceFor, verifiedEmail } from '../lib/weddingSpaceServer.js';
import { lookupMapsLink } from '../lib/venueMapsLookup.js';

export const config = { maxDuration: 300 };

/* When the daily scan runs: 9 AM in the inbox's timezone (Eastern unless one
   was saved). A cron runs at a fixed UTC hour and 9 AM Eastern is 13:00 UTC
   in summer and 14:00 in winter, so vercel.json fires at both and whichever
   run first finds it 9 o'clock or later scans; the other finds today done. */
export const AUTO_SCAN_HOUR = 9;
const TZ = 'America/New_York';
function localParts(date, tz) {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz || TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: 'numeric', hourCycle: 'h23',
    }).formatToParts(date);
    const get = (t) => parts.find((p) => p.type === t)?.value;
    return { day: `${get('year')}-${get('month')}-${get('day')}`, hour: Number(get('hour')) };
  } catch {
    return { day: date.toISOString().slice(0, 10), hour: date.getUTCHours() };
  }
}
export function isAutoScanDue(gmail, now = new Date()) {
  if (!gmail?.email || gmail.autoScan === false) return false;
  const { day, hour } = localParts(now, gmail.timezone);
  return hour >= AUTO_SCAN_HOUR && gmail.lastAutoScanDate !== day;
}

// A fresh access token for a linked inbox, or an error with .status/.code.
async function accessFor(db, uid) {
  const tokenRef = db.doc(`weddingGmailTokens/${uid}`);
  const stored = (await tokenRef.get()).data();
  if (!stored?.refreshToken) throw Object.assign(new Error('Connect a Gmail inbox first'), { status: 409, code: 'not_connected' });
  try {
    return { access: await refreshAccessToken(stored.refreshToken), email: stored.email || '' };
  } catch (err) {
    if (err.code === 'invalid_grant') {
      // Revoked, or expired (Google expires them after 7 days while the
      // OAuth app is in Testing). Forget it so the page offers Connect again.
      await tokenRef.delete().catch(() => {});
      await db.doc(`users/${uid}`).set({ weddingGmail: FieldValue.delete() }, { merge: true });
      throw Object.assign(new Error('The Gmail connection expired — connect it again'), { status: 409, code: 'not_connected' });
    }
    throw Object.assign(new Error(`Google sign-in failed: ${err.message}`), { status: 502 });
  }
}

/* One inbox's scan: refresh the token, read mail since the last scan, and
   stamp the scan time. Returns { venues, threadCount, account, since } or
   throws an error with .status (and .code 'not_connected'). */
async function scanFor(db, uid, { full = false } = {}) {
  const userRef = db.doc(`users/${uid}`);
  const fail = (status, message, code) => Object.assign(new Error(message), { status, code });
  const { access, email } = await accessFor(db, uid);
  const userSnap = await userRef.get();
  const last = userSnap.data()?.weddingGmail?.lastScanAt;
  const since = !full && last?.toDate ? last.toDate() : null;
  try {
    const { venues, threadCount, ai = null } = await scanInbox(access, { since, ownEmail: email });
    await userRef.set({ weddingGmail: { lastScanAt: FieldValue.serverTimestamp() } }, { merge: true });
    return { venues, threadCount, account: email, since: since ? since.toISOString() : null, ai };
  } catch (err) {
    if (err.status === 403) throw fail(502, 'Gmail refused the request — is the Gmail API enabled for this Google Cloud project?');
    throw fail(500, err.message || 'Scan failed');
  }
}

// A new email to the venue — never a reply in one of its threads.
// The venues and the outreach templates are the wedding's (shared, see
// lib/weddingSpaceServer.js); the Gmail connection is the caller's own.
async function draftOutreach(db, uid, venueId, templateId, email) {
  const user = (await weddingSpaceFor(db, uid, { email })).data;
  const venue = (Array.isArray(user.weddingVenues) ? user.weddingVenues : []).find((v) => v?.id === venueId);
  if (!venue) throw Object.assign(new Error('That venue isn’t on the list any more'), { status: 404 });
  const settings = replySettingsFor(user);
  return {
    to: venue.email || '',
    subject: subjectOf(settings, templateId),
    body: fillTemplate(templateOf(settings, templateId), venue),
    // Which of the saved drafts this is, and the ones to choose between.
    templateId: draftOf(settings, templateId).id,
    templates: settings.drafts.map((d) => ({ id: d.id, name: d.name })),
    threadId: '', inReplyTo: '', references: '', tailored: false,
  };
}

// Under this much text a drop is a link or a subject line, not an email.
export const MIN_EMAIL_TEXT = 120;

/* One email dropped onto the page: read the text that came with it, or —
   when all that came is a Gmail link or a subject — find that thread in the
   linked inbox and read it. */
async function readDroppedEmail(db, uid, body) {
  const fail = (status, message, code) => Object.assign(new Error(message), { status, code });
  const text = String(body.text || '').trim();
  const url = String(body.url || '').trim();
  const user = (await db.doc(`users/${uid}`).get()).data() || {};
  const { day: today } = localParts(new Date(), user.weddingGmail?.timezone);
  const ref = gmailRefFromUrl(url);
  let source = text;
  let threadId = '';
  if (text.length < MIN_EMAIL_TEXT) {
    const subject = String(body.subject || '').trim() || (!url && text && !text.includes('\n') ? text : '');
    if (!ref && !subject) {
      throw fail(400, url ? 'That link doesn’t say which email it is. Open the email, select its text, and drag that in — or copy and paste it.' : 'There was no email text in that. Open the email, select its text, and drag that in — or copy and paste it.', 'no_email');
    }
    let access;
    try {
      ({ access } = await accessFor(db, uid));
    } catch (err) {
      if (err.code !== 'not_connected') throw err;
      throw fail(409, `Only the email’s ${ref ? 'link' : 'subject'} came through. Connect Gmail above so Rally can fetch the rest — or open the email, select its text, and drag that in.`, 'not_connected');
    }
    let thread;
    try {
      thread = await findThread(access, { ...(ref || {}), subject });
    } catch (err) {
      throw fail(502, `Gmail couldn’t find it: ${err.message}`);
    }
    if (!thread) throw fail(404, 'Couldn’t find that email in the linked inbox. Open it, select its text, and drag that in instead.', 'not_found');
    source = threadText(thread);
    threadId = thread.id;
  }
  let venues;
  let ai = null;
  try {
    venues = await readEmail(source, { today, threadId });
  } catch (err) {
    // Without the reader, what the email says outright: who, where, how to
    // reach them, any amounts — the same stand-in the inbox scan falls back on.
    console.error('wedding venues: reading a dropped email failed, using a basic read', err?.status || '', err?.message || err);
    ai = { error: aiFailureReason(err), detail: aiFailureDetail(err) };
    const basic = basicEmailVenue(source, { today, ownEmail: user.weddingGmail?.email || '' });
    if (!basic.name) throw fail(502, `Couldn’t read the email: ${ai.error} (Anthropic: ${ai.detail})`, 'ai_failed');
    venues = [{ ...basic, threadIds: threadId ? [threadId] : [] }];
  }
  // A link that names its thread ties the venue to it even when the text was read.
  if (!threadId && ref?.threadId) for (const v of venues) v.threadIds = [ref.threadId];
  return { venues, threadId: threadId || ref?.threadId || '', from: threadId ? 'gmail' : 'text', ai };
}

async function scheduledScan(req, res, db, now = new Date()) {
  // Vercel sends the project's CRON_SECRET as a bearer token when one is set.
  const secret = process.env.CRON_SECRET;
  if (secret && String(req.headers.authorization || '') !== `Bearer ${secret}`) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  const users = await db.collection('users').get();
  const results = [];
  for (const userDoc of users.docs) {
    const data = userDoc.data() || {};
    if (!isAutoScanDue(data.weddingGmail, now)) continue;
    const uid = userDoc.id;
    const userRef = db.doc(`users/${uid}`);
    const { day } = localParts(now, data.weddingGmail.timezone);
    // The inbox is this person's; the venues it finds go on their wedding —
    // their own, or the one shared with them.
    const space = await weddingSpaceFor(db, uid, { userData: data });
    // Marked first, so a scan that dies half-way isn't retried all afternoon.
    await userRef.set({ weddingGmail: { lastAutoScanDate: day } }, { merge: true });
    try {
      const scan = await scanFor(db, uid);
      // Read and written in one transaction: the scan takes a while, and
      // either person may save the venues meanwhile — or while this writes.
      const { added, updated } = await db.runTransaction(async (tx) => {
        const fresh = (await tx.get(space.ref)).data() || {};
        const existing = Array.isArray(fresh.weddingVenues) ? fresh.weddingVenues.map((v) => normalizeVenue(v)) : [];
        const merged = mergeScannedVenues(existing, scan.venues, fresh.weddingVenueDismissed || []);
        // Statuses the scan moved on are dated with the couple's own day.
        const list = stampStatusChanges(existing, merged.list, day);
        if (merged.added.length || merged.updated.length) tx.set(space.ref, { weddingVenues: list }, { merge: true });
        return merged;
      });
      const summary = {
        day, threadCount: scan.threadCount, added, updatedCount: updated.length, at: now.toISOString(),
        ...(scan.ai ? { aiError: scan.ai.error, aiDetail: scan.ai.detail || '' } : {}),
      };
      await userRef.set({ weddingGmail: { lastAutoScan: summary } }, { merge: true });
      results.push({ uid, ...summary });
    } catch (err) {
      await userRef.set({ weddingGmail: { lastAutoScan: { day, error: err.message, at: now.toISOString() } } }, { merge: true }).catch(() => {});
      results.push({ uid, error: err.message });
    }
  }
  return res.status(200).json({ scanned: results.length, results });
}

const origin = (req) => `${req.headers['x-forwarded-proto'] || 'https'}://${req.headers.host}`;

export default async function handler(req, res) {
  if (req.method !== 'POST' && req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  if (!getApps().length) return res.status(500).json({ error: 'Server is missing FIREBASE_SERVICE_ACCOUNT' });
  if (req.method === 'GET') return scheduledScan(req, res, getFirestore());

  let uid;
  let callerEmail = '';
  try {
    const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const decoded = await getAuth().verifyIdToken(token);
    uid = decoded.uid;
    callerEmail = verifiedEmail(decoded);
  } catch {
    return res.status(401).json({ error: 'Sign in again' });
  }

  const db = getFirestore();
  const { action, loginHint, full } = req.body || {};
  const tokenRef = db.doc(`weddingGmailTokens/${uid}`);
  const userRef = db.doc(`users/${uid}`);

  if (action === 'connect') {
    if (!process.env.GOOGLE_CLIENT_ID) return res.status(500).json({ error: 'Server is missing GOOGLE_CLIENT_ID' });
    const nonce = randomBytes(18).toString('hex');
    await db.doc(`weddingGmailOAuth/${nonce}`).set({ uid, createdAt: FieldValue.serverTimestamp() });
    const params = new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID,
      redirect_uri: `${origin(req)}/api/google-callback`,
      response_type: 'code',
      scope: GMAIL_SCOPES,
      access_type: 'offline',
      prompt: 'consent select_account',
      include_granted_scopes: 'false',
      state: `gmail.${nonce}`,
    });
    if (loginHint) params.set('login_hint', String(loginHint));
    return res.status(200).json({ url: `https://accounts.google.com/o/oauth2/v2/auth?${params}` });
  }

  if (action === 'disconnect') {
    const snap = await tokenRef.get();
    const refreshToken = snap.data()?.refreshToken;
    if (refreshToken) {
      await fetch(`https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(refreshToken)}`, { method: 'POST' }).catch(() => {});
    }
    await tokenRef.delete().catch(() => {});
    await userRef.set({ weddingGmail: FieldValue.delete() }, { merge: true });
    return res.status(200).json({ ok: true });
  }

  // Google Maps links → the places they name. Nothing is saved here: the
  // page shows what was found and the user decides what to add.
  if (action === 'mapsImport') {
    const urls = (Array.isArray(req.body?.urls) ? req.body.urls : []).map((u) => String(u || '').trim()).filter(Boolean).slice(0, 10);
    if (!urls.length) return res.status(400).json({ error: 'Paste a Google Maps link first' });
    const places = await Promise.all(urls.map(async (url) => {
      try {
        return { url, ...(await lookupMapsLink(url)) };
      } catch (err) {
        return { url, error: err.status ? err.message : 'Could not read that link' };
      }
    }));
    return res.status(200).json({ places });
  }

  if (action === 'draftOutreach' || action === 'draftReply') {
    try {
      return res.status(200).json(await draftOutreach(db, uid, String(req.body?.venueId || ''), String(req.body?.templateId || ''), callerEmail));
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message || 'Could not draft the email', ...(err.code ? { code: err.code } : {}) });
    }
  }

  if (action === 'saveDraft') {
    const { to, subject, body, threadId, inReplyTo, references } = req.body || {};
    if (!String(to || '').includes('@')) return res.status(400).json({ error: 'Add the venue’s email address first' });
    if (!String(body || '').trim()) return res.status(400).json({ error: 'The email is empty' });
    try {
      const { access } = await accessFor(db, uid);
      const raw = buildRawEmail({ to, subject: subject || 'Wedding inquiry', body, inReplyTo, references });
      const saved = await createDraft(access, { raw, threadId: threadId || undefined });
      await userRef.set({ weddingGmail: { canDraft: true } }, { merge: true });
      return res.status(200).json(saved);
    } catch (err) {
      if (err.code === 'needs_compose') {
        await userRef.set({ weddingGmail: { canDraft: false } }, { merge: true }).catch(() => {});
        return res.status(409).json({ error: 'Reconnect Gmail and allow Rally to create drafts', code: 'needs_compose' });
      }
      return res.status(err.status && err.status < 600 ? err.status : 500).json({ error: err.message || 'Could not save the draft', ...(err.code ? { code: err.code } : {}) });
    }
  }

  if (action === 'readEmail') {
    try {
      return res.status(200).json(await readDroppedEmail(db, uid, req.body || {}));
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message || 'Could not read that email', ...(err.code ? { code: err.code } : {}) });
    }
  }

  if (action === 'scan') {
    try {
      return res.status(200).json(await scanFor(db, uid, { full }));
    } catch (err) {
      return res.status(err.status || 500).json({ error: err.message, ...(err.code ? { code: err.code } : {}) });
    }
  }

  return res.status(400).json({ error: 'Unknown action' });
}
