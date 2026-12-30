// Calling or texting someone from the Reach Out page, and logging it.
//
// iOS lets no app read your calls or messages, so the log is made at the moment
// Rally opens the dialer or Messages for you. It can't tell whether you went
// through with it, which is why the page offers an undo.
import { cleanNumber } from './textDraft.js';

const HISTORY_MAX = 20; // per person: they all share one user document
const sameName = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');

/* The friend a reach-out person is: the one they're linked to, or else the only
   one with exactly their name. Never a near match, which could ring the wrong
   person. */
export function friendFor(contact, friends) {
  const list = friends || [];
  if (contact?.friendId) return list.find((f) => f.id === contact.friendId) || null;
  const name = sameName(contact?.name);
  const named = name ? list.filter((f) => sameName(f.name) === name) : [];
  return named.length === 1 ? named[0] : null;
}

/* { Text, Call } links for a number, or null when it can't be dialled. */
export function reachLinks(phone) {
  const number = cleanNumber(phone);
  return number.replace(/\D/g, '').length >= 8 ? { Text: `sms:${number}`, Call: `tel:${number}` } : null;
}

/* The person, reached out to on `date`. `how` is 'Text', 'Call' or '' when it
   was only marked. The same thing twice in a day is logged once. */
export function withReachOut(contact, date, how = '') {
  const history = Array.isArray(contact.history) ? contact.history : [];
  const logged = history.some((h) => h.date === date && h.how === how);
  return {
    ...contact, done: true, lastReachOut: date,
    history: logged ? history : [{ date, how }, ...history].slice(0, HISTORY_MAX),
  };
}

/* `now` with its reach-out fields as they were in `before`; other edits stay. */
export function undoReachOut(now, before) {
  return { ...now, done: !!before.done, lastReachOut: before.lastReachOut || '', history: before.history || [] };
}

export const howText = (how) => ({ Text: 'Texted', Call: 'Called' }[how] || 'Marked reached out');
