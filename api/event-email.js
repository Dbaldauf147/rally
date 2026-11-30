/* global process */
// An email to an event's guests, saved as a draft in the organizer's own Gmail
// with the guest table already in it — a Gmail compose link can only carry
// plain text, so the table can't ride in on one. Nothing is sent: the page
// opens the draft and the organizer reviews and sends it from Gmail.
//
// POST with the signed-in user's Firebase ID token and
//   { to: [email], subject, body, html } → { draftId, messageId, account, url }
// `body` is the plain-text version (message + text table), `html` the rich one.
//
// It uses the Gmail connection the Wedding Venues tab already makes
// (lib/weddingGmailAuth.js), which asks for permission to write drafts. With
// no connection, or one that can only read, it answers 409 with
// code 'not_connected' / 'needs_compose' and the page falls back to the
// compose link.
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { refreshAccessToken } from '../lib/weddingVenueScan.js';
import { buildRawEmail, createDraft } from '../lib/weddingVenueDraft.js';

if (!getApps().length) {
  const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || '{}');
  if (sa.project_id) initializeApp({ credential: cert(sa) });
}

const MAX_TO = 150;
const MAX_HTML = 300_000;
const isEmail = (s) => /^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/.test(s);

export const draftUrl = (account, messageId) =>
  `https://mail.google.com/mail/${account ? `?authuser=${encodeURIComponent(account)}` : 'u/0/'}#drafts?compose=${encodeURIComponent(messageId)}`;

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (!getApps().length) return res.status(500).json({ error: 'Server is missing FIREBASE_SERVICE_ACCOUNT' });

  let uid;
  try {
    const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    uid = (await getAuth().verifyIdToken(token)).uid;
  } catch {
    return res.status(401).json({ error: 'Sign in again' });
  }

  const { to, subject, body, html } = req.body || {};
  const recipients = (Array.isArray(to) ? to : []).map((e) => String(e || '').trim()).filter(Boolean);
  if (recipients.length > MAX_TO || recipients.some((e) => !isEmail(e))) return res.status(400).json({ error: 'Those email addresses don’t look right' });
  if (!String(body || '').trim()) return res.status(400).json({ error: 'The email is empty' });
  if (String(html || '').length > MAX_HTML) return res.status(400).json({ error: 'The email is too long' });

  const db = getFirestore();
  const tokenRef = db.doc(`weddingGmailTokens/${uid}`);
  const stored = (await tokenRef.get()).data();
  if (!stored?.refreshToken) return res.status(409).json({ error: 'Connect Gmail first', code: 'not_connected' });

  let access;
  try {
    access = await refreshAccessToken(stored.refreshToken);
  } catch (err) {
    if (err.code === 'invalid_grant') {
      // Revoked or expired: forget it, as the Venues tab does, so Connect is offered again.
      await tokenRef.delete().catch(() => {});
      await db.doc(`users/${uid}`).set({ weddingGmail: FieldValue.delete() }, { merge: true }).catch(() => {});
      return res.status(409).json({ error: 'The Gmail connection expired — connect it again', code: 'not_connected' });
    }
    return res.status(502).json({ error: `Google sign-in failed: ${err.message}` });
  }

  try {
    const raw = buildRawEmail({ to: recipients.join(', '), subject: String(subject || '').slice(0, 300), body: String(body), html: html ? String(html) : undefined });
    const saved = await createDraft(access, { raw });
    const account = stored.email || '';
    return res.status(200).json({ ...saved, account, url: draftUrl(account, saved.messageId) });
  } catch (err) {
    if (err.code === 'needs_compose') {
      await db.doc(`users/${uid}`).set({ weddingGmail: { canDraft: false } }, { merge: true }).catch(() => {});
      return res.status(409).json({ error: 'Reconnect Gmail and allow Rally to create drafts', code: 'needs_compose' });
    }
    return res.status(err.status && err.status < 600 ? err.status : 500).json({ error: err.message || 'Could not save the draft' });
  }
}
