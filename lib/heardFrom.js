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

/** 'YYYY-MM-DD' in `tz`, or in Eastern when that isn't a time zone. */
export function dayIn(tz, now = new Date()) {
  const key = (timeZone) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(now);
  try { return key(tz || 'America/New_York'); } catch { return key('America/New_York'); }
}
