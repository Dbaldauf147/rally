import { describe, it, expect } from 'vitest';
import { watchDocId, snapshotOf, wishlistChanges, checkWatch, planWatchDigest, wishlistUpdateEmail } from './wishlistWatch';

const event = (over = {}) => ({
  title: 'Family Christmas',
  secretSanta: { enabled: true },
  members: {
    amy: { name: 'Amy Smith', email: 'amy@example.com' },
    ben: { name: 'Ben Jones', email: 'ben@example.com' },
    cat: { name: 'Cat Lee' },
    dan: { name: 'Dan Roe', email: 'dan@example.com', rsvp: 'no' },
  },
  wishlists: {
    ben: { items: [{ id: 'b1', text: 'Socks' }, { id: 'b2', text: 'A <b>book</b>', link: 'example.com' }] },
    cat: { items: [{ id: 'c1', text: 'Tea' }] },
  },
  ...over,
});

describe('watchDocId', () => {
  it('is stable and has no slash in it', () => {
    expect(watchDocId('e1', 'a/b', 'c')).toBe(watchDocId('e1', 'a/b', 'c'));
    expect(watchDocId('e1', 'a/b', 'c')).not.toContain('/');
    expect(watchDocId('e1', 'a', 'b~c')).not.toBe(watchDocId('e1', 'a~b', 'c'));
  });
});

describe('wishlistChanges', () => {
  it('lists what was added and taken off, by id', () => {
    const seen = [{ id: 'b1', text: 'Socks' }, { id: 'old', text: 'Gloves' }];
    const c = wishlistChanges(seen, event().wishlists.ben.items);
    expect(c.added.map((w) => w.id)).toEqual(['b2']);
    expect(c.added[0].link).toBe('https://example.com/');
    expect(c.removed).toEqual([{ id: 'old', text: 'Gloves' }]);
  });

  it('finds nothing when the list is as it was', () => {
    const items = event().wishlists.ben.items;
    expect(wishlistChanges(snapshotOf(items), items)).toEqual({ added: [], removed: [] });
    expect(wishlistChanges(undefined, undefined)).toEqual({ added: [], removed: [] });
  });
});

describe('checkWatch', () => {
  it('lets a guest with an email follow somebody else', () => {
    expect(checkWatch(event(), 'amy', 'ben')).toMatchObject({ ok: true });
  });

  it('refuses everything else', () => {
    expect(checkWatch(event(), 'amy', 'amy').ok).toBe(false);
    expect(checkWatch(event(), 'cat', 'ben').error).toMatch(/email/);
    expect(checkWatch(event(), 'amy', 'nobody').ok).toBe(false);
    expect(checkWatch(event(), 'amy', 'dan').ok).toBe(false); // said no, wrote nothing: not on the page
    expect(checkWatch(event({ secretSanta: { enabled: false } }), 'amy', 'ben').ok).toBe(false);
    expect(checkWatch(event({ cancelled: true }), 'amy', 'ben').ok).toBe(false);
    expect(checkWatch(null, 'amy', 'ben').ok).toBe(false);
  });
});

describe('planWatchDigest', () => {
  it('gives each follower one email covering every list that changed, and nothing for the rest', () => {
    const ev = event();
    const watches = [
      { id: 'w1', watcher: 'amy', target: 'ben', seen: [{ id: 'b1', text: 'Socks' }] },
      { id: 'w2', watcher: 'amy', target: 'cat', seen: [] },
      { id: 'w3', watcher: 'ben', target: 'cat', seen: snapshotOf(ev.wishlists.cat.items) },
    ];
    const { mail, drop } = planWatchDigest(ev, watches);
    expect(drop).toEqual([]);
    expect(mail).toHaveLength(1);
    expect(mail[0]).toMatchObject({ watcher: 'amy', to: 'amy@example.com', name: 'Amy Smith', watchIds: ['w1', 'w2'] });
    expect(mail[0].lists.map((l) => l.name)).toEqual(['Ben Jones', 'Cat Lee']);
    expect(mail[0].seen.w1).toEqual([{ id: 'b1', text: 'Socks' }, { id: 'b2', text: 'A <b>book</b>' }]);
  });

  it('drops follows that no longer mean anything', () => {
    const watches = [
      { id: 'w1', watcher: 'cat', target: 'ben', seen: [] }, // no email
      { id: 'w2', watcher: 'amy', target: 'gone', seen: [] },
    ];
    expect(planWatchDigest(event(), watches)).toEqual({ mail: [], drop: ['w1', 'w2'] });
    expect(planWatchDigest(null, [{ id: 'w3', watcher: 'amy', target: 'ben' }]).drop).toEqual(['w3']);
  });
});

describe('wishlistUpdateEmail', () => {
  it('lists the changes, escaped, with a link back as the follower', () => {
    const { mail } = planWatchDigest(event(), [{ id: 'w1', watcher: 'amy', target: 'ben', token: 'tok_abc', seen: [{ id: 'gone', text: 'Old & tired' }] }]);
    const { subject, html } = wishlistUpdateEmail({ ...mail[0], eventTitle: 'Family Christmas', eventId: 'ev1' });
    expect(subject).toBe("🎁 Ben's wishlist changed — Family Christmas");
    expect(html).toContain('A &lt;b&gt;book&lt;/b&gt;');
    expect(html).not.toContain('<b>book</b>');
    expect(html).toContain('Old &amp; tired');
    expect(html).toContain('/wishlist/ev1?me=amy');
    expect(html).toContain('/api/wishlist-watch?unsubscribe=tok_abc');
  });

  it('counts the lists in the subject when there are several', () => {
    const lists = [{ name: 'Ben', added: [], removed: [{ id: 'x', text: 'x' }] }, { name: 'Cat', added: [], removed: [{ id: 'y', text: 'y' }] }];
    expect(wishlistUpdateEmail({ name: 'Amy', eventTitle: 'Xmas', eventId: 'e', watcher: 'amy', lists }).subject).toBe('🎁 2 wishlists changed — Xmas');
  });
});
