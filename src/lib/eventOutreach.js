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

/*
 * The same guest table as the People & Poll grid, as HTML to paste into an
 * email: a row per person (linked couples together, as on the page), a column
 * per open date headed by its Going / TBD / Not going counts, and each vote as
 * the page draws it — a solid mark for a vote cast, a dashed one for a vote
 * assumed from a linked partner. With no dates to show (the date is set, or
 * none are open) it is a name and where they stand.
 *
 * A Gmail compose link can only carry plain text, so this goes on the
 * clipboard and is pasted in; inline styles only, as email clients drop <style>.
 *
 *   rows:    [{ name, link?: { name, mutual }, status, cells: [{ vote: 'yes'|'maybe'|'no'|null, assumed }] }]
 *   options: [{ weekday, date, tally: { yes, maybe, no, assumed } }]
 */
const VOTE_CELL = { yes: ['✓', '#DCFCE7', '#16A34A'], maybe: ['?', '#FEF3C7', '#D97706'], no: ['✗', '#FEE2E2', '#DC2626'] };
const STATUS_COLOR = { going: '#16A34A', maybe: '#D97706', tbd: '#6B7280', notgoing: '#DC2626' };
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function guestTableHtml({ rows = [], options = [] }) {
  const list = rows.filter((r) => r && String(r.name || '').trim());
  if (list.length === 0) return '';
  const font = "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;";
  const th = `${font}padding:6px 10px;border-bottom:1px solid #E5E7EB;font-size:11px;font-weight:600;color:#6B7280;`;
  const td = `${font}padding:5px 10px;border-bottom:1px solid #F1F2F4;font-size:13px;`;

  const mark = (c) => {
    const v = VOTE_CELL[c?.vote];
    if (!v) return '<span style="color:#9CA3AF;">–</span>';
    const [glyph, fill, ink] = v;
    const look = c.assumed
      ? `background:transparent;border:1px dashed ${ink};`
      : `background:${fill};border:1px solid ${fill};`;
    return `<span style="display:inline-block;width:20px;height:20px;line-height:20px;border-radius:50%;text-align:center;font-weight:700;font-size:12px;color:${ink};${look}">${glyph}</span>`;
  };

  const head = options.length
    ? options.map((o) => `<th style="${th}text-align:center;white-space:nowrap;">`
      + (o.weekday ? `<div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;">${esc(o.weekday)}</div>` : '')
      + `<div style="font-size:12px;color:#374151;">${esc(o.date)}</div>`
      + `<div style="margin-top:4px;font-size:10px;font-weight:700;line-height:1.35;">`
      + `<div style="color:#16A34A;">Going ${o.tally?.yes || 0}</div>`
      + `<div style="color:#D97706;">TBD ${o.tally?.maybe || 0}</div>`
      + `<div style="color:#DC2626;">Not going ${o.tally?.no || 0}</div>`
      + (o.tally?.assumed ? `<div style="color:#9CA3AF;font-weight:600;">${o.tally.assumed} assumed</div>` : '')
      + '</div></th>').join('')
    : `<th style="${th}text-align:left;">Status</th>`;

  const body = list.map((r) => {
    const link = r.link?.name
      ? ` <span style="font-weight:400;font-size:11px;color:#9CA3AF;">${r.link.mutual ? '⇄' : '↳'} ${esc(r.link.name)}</span>`
      : '';
    const cells = options.length
      ? options.map((_, i) => `<td style="${td}text-align:center;">${mark(r.cells?.[i])}</td>`).join('')
      : `<td style="${td}font-weight:600;color:${STATUS_COLOR[r.status] || STATUS_COLOR.tbd};">${esc(STATUS_LABEL[r.status] || STATUS_LABEL.tbd)}</td>`;
    return `<tr><td style="${td}font-weight:600;color:#111827;white-space:nowrap;">${esc(r.name)}${link}</td>${cells}</tr>`;
  }).join('');

  const key = options.length
    ? `<p style="${font}font-size:11px;color:#9CA3AF;margin:6px 0 0;">✓ works · ? maybe · ✗ can’t · – no vote yet · dashed = assumed from a linked partner</p>`
    : '';
  return `<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;border:1px solid #E5E7EB;"><thead><tr><th style="${th}text-align:left;">Person</th>${head}</tr></thead><tbody>${body}</tbody></table>${key}`;
}

/** The HTML body for a Gmail draft: the message (escaped, links made clickable, line breaks kept) with the table under it. */
export function emailHtml(body, tableHtml = '') {
  const text = esc(String(body || '').replace(/\r\n?/g, '\n'))
    .replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}">${u}</a>`)
    .replace(/\n/g, '<br>\n');
  return `<div dir="ltr" style="font-family:Arial,sans-serif;font-size:14px;">${text}</div>${tableHtml ? `<br>\n${tableHtml}` : ''}`;
}
