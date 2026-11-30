// The event page's "Reach Out" dialog: one place to text or email the guests,
// about the poll or the calendar invite, narrowed to the people it's for —
// and to pass the invite link to someone who isn't a guest yet.
//
// Three choices make a send:
//   channel   'text' | 'email'
//   kind      'poll' | 'calendar'
//   audience  'all' | 'yesmaybe' | 'going' | 'missing'
//
// This file holds the wording. Who falls in each audience is decided on the
// event page, which already knows how to read votes, RSVPs and overrides.
//
// Pure: no React, no Firestore.

export const CHANNELS = [
  { key: 'text', label: 'Text', icon: '💬' },
  { key: 'email', label: 'Email', icon: '✉' },
];

export const KINDS = [
  { key: 'poll', label: 'Poll', icon: '📊' },
  { key: 'calendar', label: 'Calendar invite', icon: '📅' },
];

export const AUDIENCES = [
  { key: 'all', label: 'Everyone invited' },
  { key: 'yesmaybe', label: 'Yeses & maybes' },
  { key: 'going', label: 'Yeses only' },
  { key: 'missing', label: 'Haven’t responded to the poll' },
];

/**
 * The message for a send. `ctx`:
 *   title, location, finalized, dateStr, pollLink, calendarLink, googleCalUrl,
 *   hasAnyVotes (somebody has voted already — the poll text says "more dates").
 * Returns { subject, body }; a text uses only the body.
 */
export function outreachMessage({ channel, kind, audience }, ctx) {
  const { title, location, finalized, dateStr, pollLink, calendarLink, googleCalUrl, hasAnyVotes } = ctx;
  const where = location ? ` at ${location}` : '';

  if (kind === 'calendar') {
    const lead = `You're invited to ${title} on ${dateStr}${where}.`;
    // A text gets the one link that works on any phone; an email has room for
    // the Google link too.
    const body = channel === 'email' && googleCalUrl
      ? `${lead}\n\nAdd to Google Calendar: ${googleCalUrl}\n\nAdd to Outlook/Apple Calendar: ${calendarLink}`
      : `${lead}\n\nAdd to your calendar: ${calendarLink}`;
    return { subject: `Calendar invite: ${title}`, body };
  }

  if (audience === 'missing') {
    return {
      subject: `Still need your vote: ${title}`,
      body: `Hey! We're still waiting on your vote for ${title}. Could you take a sec to pick the dates that work for you?\n\nVote here: ${pollLink}`,
    };
  }
  if (audience === 'going' || audience === 'yesmaybe') {
    const sure = audience === 'going';
    return {
      subject: finalized ? `Reminder: ${title}` : `Update: ${title}`,
      body: finalized
        ? `Hey! Reminder about ${title} on ${dateStr}${where}. ${sure ? 'See you there!' : 'Hope you can make it!'}\n\nDetails: ${pollLink}`
        : `Hey! Since you${sure ? "'re" : ' might be'} in for ${title}, here's where things stand.\n\nDetails: ${pollLink}`,
    };
  }
  if (finalized) {
    return {
      subject: `Reminder: ${title}`,
      body: `Hey! Just a reminder about ${title} on ${dateStr}${where}. See you there!\n\nDetails & RSVP: ${pollLink}`,
    };
  }
  return {
    subject: `You're invited: ${title}`,
    body: hasAnyVotes
      ? `People have suggested additional dates for ${title}. Would any of these new dates work for you?\n\nVote here: ${pollLink}`
      : `You're invited to ${title}!\n\nVote here on what dates you can make: ${pollLink}`,
  };
}

/**
 * The invite for someone who isn't on the guest list yet: what the event is,
 * and the link that lets them see it and RSVP. `dateStr` is left empty while
 * the date is still being voted on — there is no "when" to give.
 */
export function inviteMessage({ title, location, dateStr, inviteLink, fromName }) {
  const when = dateStr ? `\nWhen: ${dateStr}` : '';
  const where = location ? `\nWhere: ${location}` : '';
  const details = when || where ? `\n${when}${where}` : '';
  return {
    subject: `${fromName || 'Someone'} invited you to: ${title}`,
    body: `You're invited to ${title}!${details}\n\nView event & RSVP: ${inviteLink}`,
  };
}

/** A Gmail compose link, the way the event page has always opened email. */
export function gmailComposeUrl(emails, { subject, body }) {
  return `https://mail.google.com/mail/?view=cm&to=${encodeURIComponent(emails.join(','))}&su=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

// The guest table for an email: who's invited, where each person stands, and —
// while the date is still being voted on — how they voted on each date. It is
// plain text because a Gmail compose link only carries plain text, so it is a
// list rather than a grid (columns can't line up in a proportional font).
//
//   guests:  [{ name, status: 'going'|'maybe'|'tbd'|'notgoing', votes: { [optionId]: 'yes'|'maybe'|'no' } }]
//   options: [{ id, label }] — the open dates, in order. Leave empty once the
//            date is set: the votes no longer matter, only who's coming.
export const STATUS_LABEL = { going: 'Going', maybe: 'Maybe', tbd: 'TBD', notgoing: 'Not going' };
const STATUS_ORDER = ['going', 'maybe', 'tbd', 'notgoing'];
const VOTE_MARK = { yes: '✅', maybe: '🤔', no: '❌' };
export const MAX_TABLE_GUESTS = 60;

/* `perGuestVotes` false leaves out each person's own row of votes (the date
   tallies stay); `limit` caps how many people are listed by name. Both are for
   fitting a big event into a compose link — see composeWithGuestTable. */
export function guestTable({ guests = [], options = [], perGuestVotes = true, limit = MAX_TABLE_GUESTS }) {
  const list = guests
    .filter((g) => g && String(g.name || '').trim())
    .map((g) => ({ ...g, name: String(g.name).trim(), status: STATUS_LABEL[g.status] ? g.status : 'tbd', votes: g.votes || {} }))
    .sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) || a.name.localeCompare(b.name));
  if (list.length === 0) return '';

  const counts = STATUS_ORDER
    .map((s) => [s, list.filter((g) => g.status === s).length])
    .filter(([, n]) => n > 0)
    .map(([s, n]) => `${n} ${STATUS_LABEL[s].toLowerCase()}`)
    .join(' · ');
  const lines = [`WHO'S INVITED (${list.length}) — ${counts}`];

  if (options.length > 0) {
    lines.push('', `DATES (✅ works · 🤔 maybe · ❌ can't)`);
    for (const o of options) {
      const tally = ['yes', 'maybe', 'no']
        .map((v) => [v, list.filter((g) => g.votes[o.id] === v).length])
        .filter(([, n]) => n > 0)
        .map(([v, n]) => `${n} ${VOTE_MARK[v]}`)
        .join('  ');
      lines.push(`${o.label}: ${tally || 'no votes yet'}`);
    }
  }

  lines.push('');
  for (const g of list.slice(0, limit)) {
    lines.push(`${g.name} — ${STATUS_LABEL[g.status]}`);
    if (options.length > 0 && perGuestVotes) {
      const voted = options.some((o) => VOTE_MARK[g.votes[o.id]]);
      lines.push(voted
        ? `    ${options.map((o) => `${o.label} ${VOTE_MARK[g.votes[o.id]] || '–'}`).join('   ')}`
        : '    hasn’t voted yet');
    }
  }
  if (list.length > limit) lines.push(`…and ${list.length - limit} more — see the event page`);
  return lines.join('\n');
}

/** An email's message with the guest table added under it. */
export function withGuestTable(message, table) {
  if (!table) return message;
  return { ...message, body: `${message.body}\n\n——————————\n${table}` };
}

// Gmail doesn't publish how long a compose link may be, and links much past
// 8,000 characters are refused by some servers on the way — so stay under it.
export const MAX_COMPOSE_URL = 8000;

/**
 * A Gmail compose link for `message` with the guest table under it, as much
 * of the table as fits: everything; then without each person's own row of
 * votes; then fewer people by name. The headcount and the date tallies always
 * make it. `table` is guestTable's input.
 */
export function composeWithGuestTable(emails, message, table, max = MAX_COMPOSE_URL) {
  const url = (t) => gmailComposeUrl(emails, withGuestTable(message, t));
  let best = url(guestTable(table));
  if (best.length <= max) return best;
  best = url(guestTable({ ...table, perGuestVotes: false }));
  if (best.length <= max) return best;
  let lo = 0;
  let hi = Math.min(MAX_TABLE_GUESTS, (table.guests || []).length);
  while (lo < hi) { // the most names that still fit
    const mid = Math.ceil((lo + hi) / 2);
    if (url(guestTable({ ...table, perGuestVotes: false, limit: mid })).length <= max) lo = mid; else hi = mid - 1;
  }
  const fitted = url(guestTable({ ...table, perGuestVotes: false, limit: lo }));
  return fitted.length <= max ? fitted : gmailComposeUrl(emails, message);
}
