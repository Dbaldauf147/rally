// Whose text just arrived. An iPhone Shortcuts automation sends the sender (and
// nothing of the message) to api/text-received.js; this finds them among the
// Reach Out people. Pure.
import { friendFor } from '../src/lib/reachOutLog.js';

const fold = (s) => String(s ?? '').normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
// The last ten digits, so +1 or not doesn't matter. Shorter ones are short codes.
const digits = (s) => { const d = String(s ?? '').replace(/\D/g, ''); return d.length >= 10 ? d.slice(-10) : ''; };

/* The one Reach Out person `sender` is, or null. `sender` is whatever iOS gives:
   the name in the phone's contacts, a number, or an iMessage email. Two people
   it could be is nobody: better unlogged than logged to the wrong one. */
export function whoTexted(sender, contacts, friends) {
  const name = fold(sender);
  if (!name) return null;
  const number = /[a-z]/i.test(name) ? '' : digits(sender);
  const found = (Array.isArray(contacts) ? contacts : []).filter((c) => {
    if (!c?.id) return false;
    const f = friendFor(c, friends);
    if (number) return digits(f?.phone) === number;
    return fold(c.name) === name || fold(f?.name) === name || (!!f?.email && fold(f.email) === name);
  });
  return found.length === 1 ? found[0] : null;
}

/* Who whoTexted could miss, as a Map of contact id -> { kind, with?, friend? }.
   `with` is who else fits and why: [{ id, name, via, friend }], `via` being 'contact'
   (both linked to the same one), 'number' or 'name'.
     'shared'   a name or number of theirs also fits someone else, so it's nobody's
     'unmapped' no one in Contacts, so only the exact name on the row matches
     'nonumber' mapped, but with no usable number, so only an exact name matches
   `heard` is heardFrom off the user document: a text already logged shows the
   last two work out. The name saved on the iPhone can't be seen from here, so
   someone missing from this Map could still be saved there as something else. */
export function textLogProblems(contacts, friends, heard = {}) {
  const people = (Array.isArray(contacts) ? contacts : []).filter((c) => c?.id).map((c) => {
    const friend = friendFor(c, friends);
    return { c, friend, names: new Set([fold(c.name), fold(friend?.name)].filter(Boolean)), number: digits(friend?.phone) };
  });
  const out = new Map();
  for (const p of people) {
    const others = people.filter((o) => o !== p);
    const sameName = others.filter((o) => [...p.names].some((n) => o.names.has(n)));
    const sameNumber = p.number && !heard?.[p.c.id] ? others.filter((o) => o.number === p.number) : [];
    const shared = [...new Set([...sameName, ...sameNumber])];
    if (shared.length) out.set(p.c.id, { kind: 'shared', with: shared.map((o) => ({
      id: o.c.id, name: o.c.name, friend: o.friend,
      via: p.friend && o.friend?.id === p.friend.id ? 'contact' : p.number && o.number === p.number ? 'number' : 'name',
    })), friend: p.friend });
    else if (heard?.[p.c.id]) continue;
    else if (!p.friend) out.set(p.c.id, { kind: 'unmapped' });
    else if (!p.number) out.set(p.c.id, { kind: 'nonumber', friend: p.friend });
  }
  return out;
}

/** 'YYYY-MM-DD' in `tz`, or in Eastern when that isn't a time zone. */
export function dayIn(tz, now = new Date()) {
  const key = (timeZone) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(now);
  try { return key(tz || 'America/New_York'); } catch { return key('America/New_York'); }
}
