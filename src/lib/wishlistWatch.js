// Following someone's Secret Santa wishlist (lib/wishlist.js): a guest opens
// somebody's present on /wishlist/:eventId, taps "Get updates", and gets an
// email listing what was added to or taken off the lists they follow since the
// last one. It goes out shortly after the list's owner adds a gift (the page
// asks api/wishlist-watch.js to, see planListNotify), and a daily sweep there
// picks up anything that didn't — removals on their own, a failed send, an
// owner who closed the page before the nudge went.
//
// Who follows whom is NOT kept on the event doc, which every guest can read:
// following a list is a strong hint about whose name you drew. It lives in
// `wishlistWatches`, a collection only the server reads and writes, one doc
// per (event, follower, list):
//   { eventId, watcher, target, token, seen: [{ id, text }], createdAt, sentAt?, notifiedAt? }
// (`notifiedAt`, ms: when an add last emailed this follow — see NOTIFY_COOLDOWN_MS.)
// `token` is the follow's secret: the follower's browser holds it, and the
// "stop" link in each email carries it. Nothing reads follows back out — not
// for other guests, and not for the person being followed (api/wishlist-watch.js).
// `seen` is the list as the follower last heard about it — as it stood when
// they started following, then as of their last email — so each email holds
// only what changed since.
//
// Pure: no Firebase or DOM imports, so it can be tested.
import { cleanWishes, wishlistLink, wishlistPeople } from './wishlist.js';
import { APP_URL } from './pollSeriesEmail.js';
import { secretSantaEnabled } from './secretSanta.js';

export const WATCH_COLLECTION = 'wishlistWatches';

/** The link in an email that stops one follow. */
export const unsubscribeLink = (token) => `${APP_URL}/api/wishlist-watch?unsubscribe=${encodeURIComponent(token)}`;

/** The watch doc's id. Deterministic, so following twice is one doc; encoded, so a key holding "/" is safe. */
export function watchDocId(eventId, watcher, target) {
  return [eventId, watcher, target].map((s) => encodeURIComponent(String(s ?? '')).replace(/~/g, '%7E')).join('~');
}

/** What is kept of a list to compare against later: each wish's id and text. */
export function snapshotOf(items) {
  return cleanWishes(items).map((w) => ({ id: w.id, text: w.text }));
}

/** What changed from `seen` to `items`: { added: [wish], removed: [{ id, text }] }. */
export function wishlistChanges(seen, items) {
  const before = Array.isArray(seen) ? seen.filter((w) => w && w.id) : [];
  const now = cleanWishes(items);
  const had = new Set(before.map((w) => w.id));
  const has = new Set(now.map((w) => w.id));
  return {
    added: now.filter((w) => !had.has(w.id)),
    removed: before.filter((w) => !has.has(w.id)).map((w) => ({ id: w.id, text: String(w.text || '') })),
  };
}

const hasChanges = (c) => c.added.length > 0 || c.removed.length > 0;

/**
 * Whether `watcher` may follow `target` on this event, and the follower's
 * row if so: { ok: true, member } or { ok: false, status, error }.
 */
export function checkWatch(event, watcher, target) {
  if (!event || !secretSantaEnabled(event) || event.cancelled) return { ok: false, status: 400, error: 'This event has no Secret Santa wishlists.' };
  const keys = new Set(wishlistPeople(event).map((p) => p.key));
  if (!watcher || !keys.has(watcher)) return { ok: false, status: 400, error: 'Pick your name on the page first.' };
  if (!target || !keys.has(target)) return { ok: false, status: 400, error: 'That person isn’t on this event’s wishlists.' };
  if (watcher === target) return { ok: false, status: 400, error: 'That’s your own list.' };
  const member = event.members[watcher];
  if (!String(member?.email || '').includes('@')) {
    return { ok: false, status: 400, error: 'We don’t have an email address for you — ask the organizer to add it to the guest list.' };
  }
  return { ok: true, member };
}

/**
 * One event's daily round of update emails. `watches` are this event's watch
 * docs ({ id, watcher, target, seen }). Returns
 *   { mail: [{ watcher, to, name, lists: [{ target, name, added, removed }], watchIds, seen: { [watchId]: snapshot } }],
 *     drop: [watchId] }
 * — `drop` being follows that can no longer mean anything (either person gone
 * from the event, or the follower's email), which the caller deletes.
 * A follower with nothing changed gets no email.
 */
export function planWatchDigest(event, watches) {
  const drop = [];
  const byWatcher = new Map();
  const live = event && secretSantaEnabled(event) && !event.cancelled;
  const people = live ? wishlistPeople(event) : [];
  const nameOf = new Map(people.map((p) => [p.key, p.name]));

  for (const w of Array.isArray(watches) ? watches : []) {
    if (!w?.id) continue;
    const check = live ? checkWatch(event, w.watcher, w.target) : { ok: false };
    if (!check.ok) { drop.push(w.id); continue; }
    const items = event.wishlists?.[w.target]?.items;
    const changes = wishlistChanges(w.seen, items);
    if (!hasChanges(changes)) continue;
    let entry = byWatcher.get(w.watcher);
    if (!entry) {
      entry = { watcher: w.watcher, to: String(check.member.email).trim(), name: nameOf.get(w.watcher) || '', lists: [], watchIds: [], seen: {} };
      byWatcher.set(w.watcher, entry);
    }
    entry.lists.push({ target: w.target, name: nameOf.get(w.target) || 'Someone', token: w.token || '', ...changes });
    entry.watchIds.push(w.id);
    entry.seen[w.id] = snapshotOf(items);
  }

  const mail = [...byWatcher.values()];
  for (const m of mail) m.lists.sort((a, b) => a.name.localeCompare(b.name));
  return { mail, drop };
}

/** An add won't email the same follow twice inside this; the next add or the daily sweep carries it. */
export const NOTIFY_COOLDOWN_MS = 5 * 60 * 1000;

/**
 * The emails to send right after `target`'s list changed: one per follower of
 * that list who has something *added* since they last heard (removals alone
 * wait for the daily sweep), and who wasn't emailed about it in the last
 * NOTIFY_COOLDOWN_MS — so someone adding and deleting over and over can't
 * flood their followers' inboxes. Same shape as planWatchDigest.
 */
export function planListNotify(event, watches, target, now = Date.now()) {
  const mine = (Array.isArray(watches) ? watches : []).filter((w) => w && w.target === target);
  const { mail, drop } = planWatchDigest(event, mine);
  const fresh = mail.filter((m) => {
    const w = mine.find((x) => x.id === m.watchIds[0]);
    const last = Number(w?.notifiedAt) || 0;
    return m.lists.some((l) => l.added.length > 0) && !(now - last < NOTIFY_COOLDOWN_MS);
  });
  return { mail: fresh, drop };
}

const escapeHtml = (s) =>
  String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The daily email to one follower. `lists` as planWatchDigest builds them. */
export function wishlistUpdateEmail({ name, eventTitle, eventId, watcher, lists, instant = false }) {
  const title = eventTitle || 'Secret Santa';
  const firstName = String(name || '').trim().split(/\s+/)[0];
  const link = wishlistLink(eventId, watcher);
  const who = lists.map((l) => String(l.name).split(/\s+/)[0]);
  // Names in the subject are the lists *you* follow, in your own inbox — but
  // keep it to one, as subjects show on lock screens.
  const subject = lists.length === 1
    ? `🎁 ${who[0]}'s wishlist changed — ${title}`
    : `🎁 ${lists.length} wishlists changed — ${title}`;

  const section = (l) => `
      <div style="background:#fffaf0;border:1px solid #f1e4c8;border-radius:12px;padding:1rem 1.25rem;margin:0 0 0.9rem;">
        <div style="font-family:Georgia,'Times New Roman',serif;font-size:1.1rem;font-weight:700;color:#7f1d1d;margin-bottom:0.45rem;">${escapeHtml(l.name)}’s wishlist</div>
        ${l.added.length ? `
        <div style="font-size:0.75rem;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:#166534;margin:0 0 0.2rem;">Added</div>
        <ul style="margin:0 0 0.6rem;padding-left:1.2rem;color:#1f2937;">
          ${l.added.map((w) => `<li style="margin:0 0 0.2rem;">${escapeHtml(w.text)}${w.link ? ` — <a href="${escapeHtml(w.link)}" style="color:#166534;">link</a>` : ''}</li>`).join('')}
        </ul>` : ''}
        ${l.removed.length ? `
        <div style="font-size:0.75rem;font-weight:700;text-transform:uppercase;letter-spacing:0.04em;color:#9ca3af;margin:0 0 0.2rem;">Taken off</div>
        <ul style="margin:0;padding-left:1.2rem;color:#6b7280;">
          ${l.removed.map((w) => `<li style="margin:0 0 0.2rem;text-decoration:line-through;">${escapeHtml(w.text)}</li>`).join('')}
        </ul>` : ''}
        ${l.token ? `<div style="margin-top:0.6rem;font-size:0.75rem;"><a href="${escapeHtml(unsubscribeLink(l.token))}" style="color:#9ca3af;">Stop updates about ${escapeHtml(l.name)}</a></div>` : ''}
      </div>`;

  const html = `
    <div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;max-width:520px;margin:0 auto;padding:2rem;">
      <h1 style="font-size:1.5rem;color:#4f46e5;margin:0 0 0.5rem;">Rally</h1>
      <p style="color:#525252;margin:0 0 1rem;">Hey${firstName ? ` ${escapeHtml(firstName)}` : ''}! 🎄</p>
      <p style="color:#1f2937;margin:0 0 1rem;">${lists.length === 1 ? 'A wishlist you follow' : 'Wishlists you follow'} for <strong>${escapeHtml(title)}</strong> ${instant ? 'just changed' : 'changed today'}.</p>
      ${lists.map(section).join('')}
      <div style="text-align:center;margin:1.25rem 0;">
        <a href="${escapeHtml(link)}" style="display:inline-block;background:#166534;color:#fff;padding:0.7rem 1.5rem;border-radius:8px;text-decoration:none;font-weight:700;">Open the wishlists</a>
      </div>
      <p style="color:#9ca3af;font-size:0.75rem;margin-top:2rem;">You asked for updates to ${lists.length === 1 ? 'this list' : 'these lists'}. Only you can see that — nobody else is ever told who follows a list, including its owner. Keep it that way: don’t forward this email.</p>
    </div>`;
  return { subject, html };
}
