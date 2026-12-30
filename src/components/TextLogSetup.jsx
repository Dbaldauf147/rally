import { useState } from 'react';
import { doc, setDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { WEB_ORIGIN } from '../native';
import styles from './ReachOutPage.module.css';

function newToken() {
  return [...crypto.getRandomValues(new Uint8Array(20))].map(b => b.toString(16).padStart(2, '0')).join('');
}

const when = (ms) => new Date(ms).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/* How to have the iPhone log the texts you receive: one Shortcuts automation
   that sends each message's sender to api/text-received.js. iOS lets no app set
   an automation up for you, so this gives the link and the steps. */
export function TextLogSetup({ user, textLog }) {
  const [msg, setMsg] = useState('');
  const token = textLog?.token;
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const url = token ? `${WEB_ORIGIN}/api/text-received?${new URLSearchParams({ uid: user.uid, token, tz })}` : '';

  async function save(next) {
    setMsg('');
    try { await setDoc(doc(db, 'users', user.uid), { textLog: { token: next } }, { merge: true }); }
    catch (err) { setMsg(`Couldn’t save: ${err.message}`); }
  }
  async function copy() {
    try { await navigator.clipboard.writeText(url); setMsg('Copied.'); }
    catch { setMsg('Couldn’t copy. Press and hold the link to copy it.'); }
  }
  function replace() {
    if (window.confirm('Make a new link? The automation on your iPhone stops working until you paste the new one in.')) save(newToken());
  }

  const note = msg && <p role="status">{msg}</p>;

  return (
    <details className={styles.textLog}>
      <summary>Log texts you receive{textLog?.lastAt ? ' · on' : ''}</summary>
      <p>
        Your iPhone can tell Rally who texted you, using one automation in the Shortcuts app. Only the sender is sent, never
        the message, and people who aren’t on this page aren’t saved. It shows as “Texted you today” and doesn’t count as you reaching out.
      </p>
      {!token ? (
        <>
          <button type="button" className={styles.btnPrimary} onClick={() => save(newToken())}>Get my link</button>
          {note}
        </>
      ) : (
        <>
          <p role="status">
            <strong>{textLog.lastAt ? `Last text received ${when(textLog.lastAt)}.` : 'No texts received yet.'}</strong>
            {textLog.lastAt && !textLog.lastMatched && ' It didn’t match anyone here. Their name has to be the same here, or in Contacts, as on your iPhone, or their number has to be in Contacts.'}
          </p>
          <div className={styles.textLogUrl}>{url}</div>
          <div className={styles.textLogActions}>
            <button type="button" className={styles.btnPrimary} onClick={copy}>Copy link</button>
            <button type="button" className={styles.btn} onClick={replace}>Make a new link</button>
          </div>
          {note}
          <p>Keep this link to yourself: anyone who has it could add entries to your log.</p>
          <ol>
            <li>In <b>Shortcuts</b>, open <b>Automation</b>, tap <b>+</b> and choose <b>Message</b>. (On iOS 27 there’s no Automation tab: make a new shortcut and add the Message trigger to it.)</li>
            <li>Leave <b>Sender</b> as any sender. In <b>Message Contains</b>, type one space. That catches every text except one-word ones.</li>
            <li>Choose <b>Run Immediately</b> and turn off <b>Notify When Run</b>. (On iOS 27, turn off Confirm Before Run.)</li>
            <li>Make a new blank automation and add the action <b>Get Contents of URL</b>. Paste your link as the URL.</li>
            <li>Open the action’s options. Set <b>Method</b> to <b>POST</b> and <b>Request Body</b> to <b>JSON</b>.</li>
            <li>Add a <b>Text</b> field. Its key is <b>from</b>. For its value pick <b>Shortcut Input</b>, tap it, and choose <b>Sender</b>.</li>
            <li>Save it, then have someone on this page text you a few words. The line above should change.</li>
          </ol>
        </>
      )}
    </details>
  );
}
