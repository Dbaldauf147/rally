import { describe, it, expect } from 'vitest';
import {
  isWeddingField, weddingFieldsOf, hasWeddingData, cleanEditors, pickSpace, friendLinksFor, friendsFromLinks, stableJson, MOVED_FLAG,
} from './weddingSpaceCore';

describe('which fields are the wedding', () => {
  it('takes every wedding field but the personal ones, and nothing else', () => {
    const user = {
      weddingContacts: [{ id: 'g1' }], weddingVenues: [], weddingDigest: { enabled: true }, weddingGuestStore: 'docs',
      weddingGmail: { email: 'me@gmail.com' }, weddingFriendsSynced: true, weddingHiddenFriendIds: ['f1'], [MOVED_FLAG]: 'weddings/u1',
      reachOuts: [], friendFields: {}, email: 'me@x.com', weddings: 'not a wedding field',
    };
    expect(Object.keys(weddingFieldsOf(user)).sort()).toEqual(['weddingContacts', 'weddingDigest', 'weddingGuestStore', 'weddingVenues']);
    expect(isWeddingField('weddingGmail')).toBe(false);
    expect(isWeddingField('wedding')).toBe(false);
    expect(hasWeddingData({ weddingGmail: {}, reachOuts: [] })).toBe(false);
    expect(hasWeddingData({ weddingChecklist: [] })).toBe(true);
  });
});

describe('cleanEditors', () => {
  it('keeps real addresses, lower-cased, once, never the owner', () => {
    expect(cleanEditors([' JoanneJYSeo@gmail.com ', 'joannejyseo@gmail.com', 'not an email', 'BaldaufDan@gmail.com', '', null], 'baldaufdan@gmail.com'))
      .toEqual(['joannejyseo@gmail.com']);
  });
});

describe('pickSpace', () => {
  it('own moved wedding first, then one shared, then the user document', () => {
    expect(pickSpace('dan', { [MOVED_FLAG]: 'weddings/dan' }, 'other')).toEqual({ id: 'dan', role: 'owner', path: ['weddings', 'dan'] });
    expect(pickSpace('jo', {}, 'dan')).toEqual({ id: 'dan', role: 'editor', path: ['weddings', 'dan'] });
    expect(pickSpace('dan', {}, '')).toEqual({ id: 'dan', role: 'legacy', path: ['users', 'dan'] });
    expect(pickSpace('dan', {}, 'dan')).toMatchObject({ role: 'legacy' }); // a pointer to yourself isn't sharing
  });
});

describe('the Friends links a shared wedding carries', () => {
  const friends = new Map([
    ['f1', { id: 'f1', name: 'Amy Smith', phone: '555', email: 'amy@x.com', address: '1 Main', linkedTo: 'f2' }],
    ['f2', { id: 'f2', name: 'Ben Smith', linkedTo: 'f1' }],
    ['f3', { id: 'f3', name: 'Not a guest', phone: '999' }],
    ['f4', { id: 'f4', name: 'Self link', linkedTo: 'f4' }],
  ]);
  it('holds only the guests’ contacts, and only their name and couple link', () => {
    const links = friendLinksFor([[{ id: 'g1', friendId: 'f1' }, { id: 'g2', friendId: 'f2' }], [{ id: 'g3', friendId: 'f4' }, { id: 'g4', friendId: 'gone' }, { id: 'g5' }]], friends);
    expect(links).toEqual({ f1: { name: 'Amy Smith', linkedTo: 'f2' }, f2: { name: 'Ben Smith', linkedTo: 'f1' }, f4: { name: 'Self link', linkedTo: '' } });
    expect(JSON.stringify(links)).not.toMatch(/555|amy@x|Main|Not a guest/);
  });
  it('reads back as contacts shaped like the Friends ones', () => {
    const back = friendsFromLinks({ f1: { name: 'Amy Smith', linkedTo: 'f2' } });
    expect(back.get('f1')).toEqual({ id: 'f1', name: 'Amy Smith', linkedTo: 'f2' });
    expect(friendsFromLinks(null).size).toBe(0);
  });
});

describe('stableJson', () => {
  it('ignores key order and reads timestamps by their time', () => {
    expect(stableJson({ b: 1, a: [{ y: 2, x: 1 }] })).toBe(stableJson({ a: [{ x: 1, y: 2 }], b: 1 }));
    expect(stableJson({ t: { toMillis: () => 5 } })).toBe(stableJson({ t: { toMillis: () => 5, other: 1 } }));
    expect(stableJson({ a: 1 })).not.toBe(stableJson({ a: 2 }));
  });
});

import { merge3 } from './weddingSpaceCore';

describe('merge3 — two people saving at once', () => {
  const v = (id, extra = {}) => ({ id, name: id.toUpperCase(), status: 'Researching', ...extra });

  it('is exactly the save when nobody else changed anything', () => {
    const base = [v('a'), v('b')];
    const next = [v('b'), v('a', { status: 'Toured' })];
    expect(merge3(base, next, base)).toEqual(next);
  });

  it('keeps a venue the other person added while I edited another', () => {
    const base = [v('a'), v('b')];
    const mine = [v('a', { status: 'Toured' }), v('b')];
    const theirs = [v('a'), v('b'), v('c')];
    expect(merge3(base, mine, theirs)).toEqual([v('a', { status: 'Toured' }), v('b'), v('c')]);
  });

  it('merges edits to the same venue field by field; the same field: the later save wins', () => {
    const base = [v('a', { notes: '', price: 1 })];
    const mine = [v('a', { notes: 'nice', price: 2 })];
    const theirs = [v('a', { notes: '', price: 1, status: 'Inquired' })];
    expect(merge3(base, mine, theirs)).toEqual([v('a', { notes: 'nice', price: 2, status: 'Inquired' })]);
    expect(merge3(base, mine, [v('a', { notes: 'theirs', price: 1 })])[0].notes).toBe('nice');
  });

  it('removals: mine apply, theirs stay applied, and a venue I never touched isn’t resurrected', () => {
    const base = [v('a'), v('b'), v('c')];
    expect(merge3(base, [v('a'), v('c')], [v('a'), v('b'), v('c'), v('d')]).map((x) => x.id)).toEqual(['a', 'c', 'd']);
    expect(merge3(base, [v('a', { status: 'Toured' }), v('b'), v('c')], [v('a'), v('c')]).map((x) => x.id)).toEqual(['a', 'c']);
  });

  it('nested lists with ids (checklist phases → tasks) merge all the way down', () => {
    const base = { phases: [{ id: 'p1', tasks: [{ id: 't1', done: false }, { id: 't2', done: false }] }] };
    const mine = { phases: [{ id: 'p1', tasks: [{ id: 't1', done: true }, { id: 't2', done: false }] }] };
    const theirs = { phases: [{ id: 'p1', tasks: [{ id: 't1', done: false }, { id: 't2', done: true }, { id: 't3', done: false }] }] };
    expect(merge3(base, mine, theirs)).toEqual({ phases: [{ id: 'p1', tasks: [{ id: 't1', done: true }, { id: 't2', done: true }, { id: 't3', done: false }] }] });
  });

  it('lists of names: both people’s additions and removals apply', () => {
    expect(merge3(['Family', 'Work'], ['Family', 'Work', 'College'], ['Family', 'Neighbors'])).toEqual(['Family', 'College', 'Neighbors']);
  });

  it('maps: keys I removed go, keys they added stay', () => {
    expect(merge3({ a: 1, b: 2 }, { a: 1 }, { a: 1, b: 2, c: 3 })).toEqual({ a: 1, c: 3 });
    expect(merge3({ a: 1 }, { a: 5 }, { a: 1, z: 9 })).toEqual({ a: 5, z: 9 });
  });

  it('a field never stored yet, or no base: the save as given', () => {
    expect(merge3({ seeded: true }, { seeded: true, x: 1 }, undefined)).toEqual({ seeded: true, x: 1 });
    // Created by both at once: both people's values kept.
    expect(merge3(undefined, [1], [2])).toEqual([1, 2]);
  });
});
