// The scheduled Christmas gift email (api/gift-digest.js): the owner's gift
// list from the Gifts tab, as a table — who they're buying for, whether
// they've got it and wrapped it, what they got, when it arrives, and the ideas saved for anyone still to buy.
//
// Pure, so the page, the endpoint and the tests agree on what it says and on
// when it is due.
import { cleanGiftEmail, cleanGiftEmailRule, linkify, giftRowState, sortGiftRows, GIFT_ROW_COLORS, giftArrivesText } from './gifts.js';

// 8 AM in the owner's timezone. Vercel runs this cron at fixed UTC hours, so
// vercel.json fires it at 12:00 and 13:00 UTC (8 AM Eastern in summer and in
// winter); whichever run first finds it 8 or later sends, the other finds the
// day already sent.
export const GIFT_EMAIL_HOUR = 8;
export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function parts(date, tz) {
  try {
    const p = new Intl.DateTimeFormat('en-US', {
      timeZone: tz || 'America/New_York',
      year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short', hour: 'numeric', hourCycle: 'h23',
    }).formatToParts(date);
    const get = (t) => p.find((x) => x.type === t)?.value;
    return {
      dateKey: `${get('year')}-${get('month')}-${get('day')}`,
      weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday')),
      hour: Number(get('hour')),
    };
  } catch {
    return { dateKey: date.toISOString().slice(0, 10), weekday: date.getUTCDay(), hour: date.getUTCHours() };
  }
}

/** The owner's local calendar day, as 'YYYY-MM-DD' — what lastSentDate holds. */
export const giftEmailDateKey = (now, tz) => parts(now, tz).dateKey;

export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const dayNumber = (dateKey) => {
  const [y, m, d] = dateKey.split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / 86400000);
};

/** The rule (frequency and days) in force on 'MM-DD' `monthDay`: the latest phase that has begun, else the base one. */
export function giftEmailRuleOn(cfg, monthDay) {
  const c = cleanGiftEmail(cfg);
  let rule = { frequency: c.frequency, sendWeekday: c.sendWeekday, sendWeekday2: c.sendWeekday2 };
  for (const p of c.phases) if (p.from <= monthDay) rule = p;
  return rule;
}

const sendsOn = (rule, weekday) => rule.frequency === 'daily'
  || weekday === rule.sendWeekday
  || (rule.frequency === 'twiceweekly' && weekday === rule.sendWeekday2);

/**
 * Whether the scheduled email should go out on this cron run. Before the
 * year's start date it waits; then the rule for the day (see phases) picks
 * the days. Every-2-weeks counts fortnights from the last send, so it skips
 * the week after one (a missed week just sends next time).
 */
export function giftEmailDue(cfg, now = new Date()) {
  const c = cleanGiftEmail(cfg);
  if (!c.enabled) return false;
  const p = parts(now, c.timezone);
  const monthDay = p.dateKey.slice(5);
  if (c.startDate && monthDay < c.startDate) return false;
  const rule = giftEmailRuleOn(c, monthDay);
  if (!sendsOn(rule, p.weekday)) return false;
  if (p.hour < GIFT_EMAIL_HOUR) return false;
  if (c.lastSentDate === p.dateKey) return false;
  if (rule.frequency === 'every2weeks' && /^\d{4}-\d{2}-\d{2}$/.test(c.lastSentDate)) {
    const gap = dayNumber(p.dateKey) - dayNumber(c.lastSentDate);
    if (gap > 0 && gap < 14) return false;
  }
  return true;
}

/** "November 15" for a 'MM-DD' start date. */
export const giftEmailStartText = (startDate) => {
  const [m, d] = String(startDate || '').split('-').map(Number);
  return m && d ? `${MONTHS[m - 1]} ${d}` : '';
};

/** "every Sunday", "every Sunday and Wednesday", "every day" — one rule. */
export function giftEmailRuleText(rule) {
  const r = cleanGiftEmailRule(rule);
  if (r.frequency === 'daily') return 'every day';
  if (r.frequency === 'every2weeks') return `every other ${WEEKDAYS[r.sendWeekday]}`;
  if (r.frequency === 'twiceweekly') {
    const [a, b] = [r.sendWeekday, r.sendWeekday2].sort((x, y) => x - y);
    return `every ${WEEKDAYS[a]} and ${WEEKDAYS[b]}`;
  }
  return `every ${WEEKDAYS[r.sendWeekday]}`;
}

/**
 * "every Sunday", "every other Sunday from November 15", "every Sunday from
 * November 1, then every Sunday and Wednesday from December 1" — how the
 * page and the email name the schedule.
 */
export function giftEmailScheduleText(cfg) {
  const c = cleanGiftEmail(cfg);
  const base = giftEmailRuleText(c);
  const first = c.startDate ? `${base} from ${giftEmailStartText(c.startDate)}` : base;
  return [first, ...c.phases.map((p) => `${giftEmailRuleText(p)} from ${giftEmailStartText(p.from)}`)].join(', then ');
}

const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const fmtDate = (d) => {
  try {
    return d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
  } catch {
    return '';
  }
};

const head = 'text-align:left;padding:8px 10px;background:#fef2f2;color:#991b1b;font-size:0.72rem;text-transform:uppercase;letter-spacing:0.04em;border-bottom:1px solid #fecaca;';
const cell = 'padding:9px 10px;border-bottom:1px solid #f3f4f6;vertical-align:top;font-size:0.88rem;';
const muted = (s) => (s ? `<div style="color:#9ca3af;font-size:0.75rem;margin-top:2px;">${s}</div>` : '');

function ideasHtml(ideas) {
  if (!ideas.length) return '<span style="color:#9ca3af;">No gift ideas saved yet</span>';
  return `<ul style="margin:0;padding-left:16px;">${ideas.map((g) => `<li>${linkify(g).map((p) => (p.href
    ? `<a href="${esc(p.href)}" style="color:#b91c1c;">${esc(p.text)}</a>`
    : esc(p.text))).join('')}</li>`).join('')}</ul>`;
}

/**
 * `groups` is what secretSantaGifts returns. Returns { subject, html }, or
 * null when there is nothing to send (no event with names drawn).
 */
export function buildGiftEmail(groups, { appUrl = '', schedule = '' } = {}) {
  const list = Array.isArray(groups) ? groups : [];
  if (list.length === 0) return null;

  const counts = list.reduce((acc, g) => {
    const people = g.rows.filter((r) => r.name);
    return {
      total: acc.total + people.length,
      got: acc.got + people.filter((r) => r.got).length,
      wrapped: acc.wrapped + people.filter((r) => r.wrapped).length,
    };
  }, { total: 0, got: 0, wrapped: 0 });
  const left = counts.total - counts.got;

  const sections = list.map((g) => {
    const rows = sortGiftRows(g.rows, (r) => (r.name ? r : null)).map((r) => {
      const who = r.name
        ? `<span style="font-weight:600;color:#111827;${r.got ? 'text-decoration:line-through;color:#6b7280;' : ''}">${esc(r.name)}</span>`
        : '<span style="color:#9ca3af;">No pick yet</span>';
      const status = !r.name ? '' : r.got
        ? '<span style="color:#15803d;font-weight:700;">✓ Got it</span>'
        : '<span style="color:#b45309;font-weight:600;">Still to buy</span>';
      const wrap = !r.name ? '' : r.wrapped
        ? '<span style="color:#15803d;font-weight:700;">✓ Wrapped</span>'
        : '<span style="color:#9ca3af;">Not yet</span>';
      const bg = r.name && GIFT_ROW_COLORS[giftRowState(r)];
      const arrives = r.name ? giftArrivesText(r) : '';
      let detail;
      if (!r.name) detail = '<span style="color:#9ca3af;">Names aren’t drawn, or you aren’t in this draw</span>';
      else if (r.gift) detail = `<div style="color:#111827;">${esc(r.gift)}</div>`;
      else if (r.got) detail = '<span style="color:#9ca3af;">—</span>';
      else detail = r.found ? ideasHtml(r.ideas) : '<span style="color:#b45309;">Not on your Friends page, so no gift ideas to show</span>';
      return `
        <tr${bg ? ` style="background:${bg};"` : ''}>
          <td style="${cell}">${who}${muted(esc(r.role))}</td>
          <td style="${cell}white-space:nowrap;">${status}</td>
          <td style="${cell}white-space:nowrap;">${wrap}</td>
          <td style="${cell}color:#374151;">${detail}</td>
          <td style="${cell}white-space:nowrap;color:#374151;">${arrives ? esc(arrives) : '<span style="color:#9ca3af;">—</span>'}</td>
        </tr>`;
    }).join('');
    const when = g.date
      ? ` <span style="color:#6b7280;font-weight:400;">· ${esc(fmtDate(g.date))}${g.daysUntil != null ? ` · ${g.daysUntil === 0 ? 'today' : `${g.daysUntil} day${g.daysUntil === 1 ? '' : 's'} to go`}` : ''}</span>`
      : '';
    const title = appUrl
      ? `<a href="${esc(appUrl)}/event/${esc(g.eventId)}" style="color:#111827;text-decoration:none;">${esc(g.title)}</a>`
      : esc(g.title);
    return `
      <h2 style="font-size:1rem;margin:1.5rem 0 0.5rem;color:#111827;">${title}${when}</h2>
      <table role="presentation" style="width:100%;border-collapse:collapse;border:1px solid #fecaca;">
        <thead><tr>
          <th style="${head}">Who</th>
          <th style="${head}">Status</th>
          <th style="${head}">Wrapped</th>
          <th style="${head}">What I got / ideas</th>
          <th style="${head}">Arrives by</th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table>`;
  }).join('');

  const subject = left === 0
    ? `🎁 Gift list: all ${counts.total} bought`
    : `🎁 Gift list: ${left} still to buy (${counts.got} of ${counts.total} done)`;

  const html = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:720px;margin:0 auto;padding:1.5rem;">
      <h1 style="font-size:1.35rem;color:#991b1b;margin:0 0 0.25rem;">🎄 Your Christmas gift list</h1>
      <p style="color:#4b5563;margin:0;">${counts.got} of ${counts.total} bought${left ? ` — ${left} to go` : ' — all done!'} · ${counts.wrapped} of ${counts.total} wrapped.</p>
      ${sections}
      ${appUrl ? `<a href="${esc(appUrl)}/event/${esc(list[0].eventId)}" style="display:inline-block;background:#b91c1c;color:#fff;padding:0.55rem 1.1rem;border-radius:8px;text-decoration:none;font-weight:600;margin-top:1.25rem;">Open the gift list</a>` : ''}
      <p style="color:#9ca3af;font-size:0.75rem;margin-top:1.5rem;">Sent ${esc(schedule || 'on your schedule')} at 8 AM. Change or turn it off on the Gifts tab of the event. It stops on its own once the day has passed.</p>
    </div>`;

  return { subject, html };
}
