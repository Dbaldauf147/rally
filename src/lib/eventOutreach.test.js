import { describe, it, expect } from 'vitest';
import { outreachMessage, inviteMessage, gmailComposeUrl, guestTable, guestTableHtml, emailHtml, withGuestTable, composeWithGuestTable, MAX_TABLE_GUESTS, MAX_COMPOSE_URL, AUDIENCES, KINDS, CHANNELS } from './eventOutreach';

const ctx = {
  title: 'Steak Night', location: 'Keens', finalized: false, dateStr: 'Thursday, December 3, 2026',
  pollLink: 'https://x/poll/1', calendarLink: 'https://x/ics', googleCalUrl: 'https://g/cal', hasAnyVotes: false,
};
const msg = (channel, kind, audience, over = {}) => outreachMessage({ channel, kind, audience }, { ...ctx, ...over });

describe('outreachMessage', () => {
  it('has wording for every combination', () => {
    for (const c of CHANNELS) for (const k of KINDS) for (const a of AUDIENCES) {
      const m = msg(c.key, k.key, a.key);
      expect(m.subject).toContain('Steak Night');
      expect(m.body).toContain('Steak Night');
      expect(m.body).not.toMatch(/undefined|null/);
    }
  });
  it('poll: invites everyone, and says so differently once votes are in', () => {
    expect(msg('text', 'poll', 'all').body).toBe("You're invited to Steak Night!\n\nVote here on what dates you can make: https://x/poll/1");
    expect(msg('text', 'poll', 'all', { hasAnyVotes: true }).body).toContain('additional dates');
  });
  it('poll: nudges the people who have not responded', () => {
    const m = msg('email', 'poll', 'missing');
    expect(m.subject).toBe('Still need your vote: Steak Night');
    expect(m.body).toContain("still waiting on your vote");
    expect(m.body).toContain('https://x/poll/1');
  });
  it('poll: a finalized event becomes a reminder with the date and place', () => {
    expect(msg('text', 'poll', 'yesmaybe', { finalized: true }).body)
      .toBe('Hey! Reminder about Steak Night on Thursday, December 3, 2026 at Keens. Hope you can make it!\n\nDetails: https://x/poll/1');
    expect(msg('text', 'poll', 'going', { finalized: true }).body).toContain('See you there!');
  });
  it('calendar: a text carries one link, an email both', () => {
    const t = msg('text', 'calendar', 'yesmaybe').body;
    expect(t).toContain('Add to your calendar: https://x/ics');
    expect(t).not.toContain('https://g/cal');
    const e = msg('email', 'calendar', 'yesmaybe').body;
    expect(e).toContain('https://g/cal');
    expect(e).toContain('https://x/ics');
  });
  it('leaves the place out when there is none', () => {
    expect(msg('text', 'calendar', 'all', { location: '' }).body).toContain('on Thursday, December 3, 2026.');
  });
});

describe('gmailComposeUrl', () => {
  it('encodes recipients, subject and body', () => {
    const url = gmailComposeUrl(['a@x.com', 'b@x.com'], { subject: 'Hi & bye', body: 'line 1\nline 2' });
    expect(url).toContain('to=a%40x.com%2Cb%40x.com');
    expect(url).toContain('su=Hi%20%26%20bye');
    expect(url).toContain('body=line%201%0Aline%202');
  });
});

describe('inviteMessage', () => {
  const base = { title: 'Steak Night', inviteLink: 'https://x/invite/abc', fromName: 'Dan' };
  it('says what, when, where and gives the link', () => {
    const m = inviteMessage({ ...base, location: 'Keens', dateStr: 'Thursday, December 3, 2026' });
    expect(m.subject).toBe('Dan invited you to: Steak Night');
    expect(m.body).toBe("You're invited to Steak Night!\n\nWhen: Thursday, December 3, 2026\nWhere: Keens\n\nView event & RSVP: https://x/invite/abc");
  });
  it('leaves out a date that has not been chosen, and a place that is not set', () => {
    const m = inviteMessage({ ...base, dateStr: '', fromName: '' });
    expect(m.subject).toBe('Someone invited you to: Steak Night');
    expect(m.body).toBe("You're invited to Steak Night!\n\nView event & RSVP: https://x/invite/abc");
  });
});

describe('guestTable', () => {
  const options = [{ id: 'a', label: 'Sat Dec 6' }, { id: 'b', label: 'Sat Dec 13' }];
  const guests = [
    { name: 'Zoe', status: 'tbd', votes: {} },
    { name: 'Amy', status: 'going', votes: { a: 'yes', b: 'no' } },
    { name: 'Ben', status: 'notgoing', votes: { a: 'no', b: 'no' } },
    { name: 'Cat', status: 'maybe', votes: { a: 'maybe' } },
    { name: '  ', status: 'going' },
  ];

  it('lists everyone by where they stand, with each date and how they voted', () => {
    expect(guestTable({ guests, options })).toBe([
      "WHO'S INVITED (4) — 1 going · 1 maybe · 1 tbd · 1 not going",
      '',
      "DATES (✅ works · 🤔 maybe · ❌ can't)",
      'Sat Dec 6: 1 ✅  1 🤔  1 ❌',
      'Sat Dec 13: 2 ❌',
      '',
      'Amy — Going',
      '    Sat Dec 6 ✅   Sat Dec 13 ❌',
      'Cat — Maybe',
      '    Sat Dec 6 🤔   Sat Dec 13 –',
      'Zoe — TBD',
      '    hasn’t voted yet',
      'Ben — Not going',
      '    Sat Dec 6 ❌   Sat Dec 13 ❌',
    ].join('\n'));
  });

  it('leaves the dates out once the date is set', () => {
    const t = guestTable({ guests, options: [] });
    expect(t).not.toContain('DATES');
    expect(t).not.toContain('voted');
    expect(t.split('\n').slice(2)).toEqual(['Amy — Going', 'Cat — Maybe', 'Zoe — TBD', 'Ben — Not going']);
  });

  it('is empty with nobody to list, and caps a huge list', () => {
    expect(guestTable({ guests: [] })).toBe('');
    const many = Array.from({ length: MAX_TABLE_GUESTS + 5 }, (_, i) => ({ name: `G${String(i).padStart(3, '0')}`, status: 'tbd' }));
    expect(guestTable({ guests: many })).toContain('…and 5 more — see the event page');
  });

  it('goes under the message, and keeps the compose link a sane length', () => {
    const m = withGuestTable({ subject: 'S', body: 'Hi' }, 'TABLE');
    expect(m).toEqual({ subject: 'S', body: 'Hi\n\n——————————\nTABLE' });
    expect(withGuestTable({ subject: 'S', body: 'Hi' }, '')).toEqual({ subject: 'S', body: 'Hi' });
  });

  it('fits a big event into the compose link, dropping detail before people, and never the tallies', () => {
    const opts = Array.from({ length: 8 }, (_, i) => ({ id: `o${i}`, label: `Sat Dec ${i + 6}` }));
    const mk = (n) => Array.from({ length: n }, (_, i) => ({ name: `Guest Number ${i}`, status: 'going', votes: Object.fromEntries(opts.map((o) => [o.id, 'yes'])) }));
    const msg = { subject: 'S', body: 'Hi' };
    const body = (url) => decodeURIComponent(new URL(url).searchParams.get('body'));

    const small = composeWithGuestTable(['a@b.com'], msg, { guests: mk(5), options: opts });
    expect(body(small)).toContain('Sat Dec 6 ✅');

    const mid = composeWithGuestTable(['a@b.com'], msg, { guests: mk(40), options: opts });
    expect(mid.length).toBeLessThanOrEqual(MAX_COMPOSE_URL);
    expect(body(mid)).toContain('Guest Number 39');
    expect(body(mid)).not.toContain('Sat Dec 6 ✅');
    expect(body(mid)).toContain('Sat Dec 13: 40 ✅');

    const huge = composeWithGuestTable(['a@b.com'], msg, { guests: mk(60).map((g) => ({ ...g, name: g.name.repeat(10) })), options: opts });
    expect(huge.length).toBeLessThanOrEqual(MAX_COMPOSE_URL);
    expect(body(huge)).toMatch(/…and \d+ more — see the event page/);
    expect(body(huge)).toContain("WHO'S INVITED (60)");
  });
});

describe('guestTableHtml', () => {
  const options = [
    { weekday: 'Sat', date: 'Jan 2', tally: { yes: 10, maybe: 0, no: 0, assumed: 5 } },
    { weekday: 'Sun', date: 'Jan 3', tally: { yes: 9, maybe: 1, no: 0, assumed: 0 } },
  ];
  const rows = [
    { name: 'Dan Baldauf', link: { name: 'Joanne Seo', mutual: true }, status: 'going', cells: [{ vote: 'yes', assumed: true }, { vote: 'maybe', assumed: false }] },
    { name: 'Amanda <Brehove>', status: 'tbd', cells: [{ vote: null }, { vote: null }] },
  ];

  it('draws the page grid: date headers with their counts, a row per person, solid and dashed marks', () => {
    const html = guestTableHtml({ rows, options });
    expect(html).toMatch(/^<table/);
    expect(html).toContain('Sat</div>');
    expect(html).toContain('Jan 2');
    expect(html).toContain('Going 10');
    expect(html).toContain('5 assumed');
    expect(html).not.toContain('0 assumed');
    expect(html).toContain('⇄ Joanne Seo');
    expect(html).toContain('border:1px dashed #16A34A');      // Dan's assumed yes
    expect(html).toContain('background:#FEF3C7');              // Dan's own maybe
    expect(html).toContain('Amanda &lt;Brehove&gt;');          // escaped
    expect((html.match(/<tr>/g) || []).length).toBe(3);         // header + 2 people
    expect(html).not.toContain('<style');                       // inline only, for email
  });

  it('shows where people stand when there are no dates to vote on', () => {
    const html = guestTableHtml({ rows, options: [] });
    expect(html).toContain('Status');
    expect(html).toContain('Going');
    expect(html).toContain('TBD');
    expect(html).not.toContain('dashed');
  });

  it('is empty with nobody to show', () => {
    expect(guestTableHtml({ rows: [] })).toBe('');
  });
});

describe('emailHtml', () => {
  it('keeps the message as written, with working links, and the table under it', () => {
    const html = emailHtml("You're invited <3\n\nVote here: https://x.app/poll/1?name=Friend", '<table></table>');
    expect(html).toContain('You&#39;re invited &lt;3'.replace('&#39;', "'"));
    expect(html).toContain('<a href="https://x.app/poll/1?name=Friend">https://x.app/poll/1?name=Friend</a>');
    expect(html).toContain('<br>');
    expect(html.endsWith('<table></table>')).toBe(true);
    expect(emailHtml('Hi')).not.toContain('<table');
  });
});
