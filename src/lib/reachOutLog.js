// Logging that you reached out to someone on the Reach Out page.

const HISTORY_MAX = 20; // per person: they all share one user document
const sameName = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');

/* The friend a reach-out person is: the one they're linked to, or else the only
   one with exactly their name. Never a near match, which could be the wrong
   person. */
export function friendFor(contact, friends) {
  const list = friends || [];
  if (contact?.friendId) return list.find((f) => f.id === contact.friendId) || null;
  const name = sameName(contact?.name);
  const named = name ? list.filter((f) => sameName(f.name) === name) : [];
  return named.length === 1 ? named[0] : null;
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

export const howText = (how) => ({ Text: 'Texted', Call: 'Called' }[how] || 'Marked reached out');
