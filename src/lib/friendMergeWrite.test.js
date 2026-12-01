// A Friends merge puts the duplicates in the trash instead of deleting them.
import { describe, it, expect, vi } from 'vitest';

const writes = [];
vi.mock('../firebase', () => ({ db: {}, auth: {} }));
const userDocs = { 'users/u1': { reachOuts: [{ friendId: 'dup' }] } };
vi.mock('firebase/firestore', () => ({
  doc: (_db, ...segs) => ({ path: segs.join('/') }),
  setDoc: async (ref, data) => { writes.push(['set', ref.path, data]); },
  updateDoc: async (ref, data) => { writes.push(['update', ref.path, data]); },
  runTransaction: async (_db, fn) => fn({
    get: async (ref) => ({ data: () => userDocs[ref.path] }),
    set: (ref, data) => { writes.push(['tx', ref.path, data]); },
  }),
}));
// Where the user's wedding is: on their own document, or moved to its shared space.
let weddingPath = ['users', 'u1'];
// The guest lists go through the one save path; this stands in for it with a
// stored list to work from.
vi.mock('./weddingGuestStore', () => ({
  ownWeddingPath: async () => weddingPath,
  saveGuestLists: async (path, resolve) => {
    const onUserDoc = path[0] === 'users';
    const out = resolve({ weddingContacts: [{ id: 'g1', friendId: 'dup' }, { id: 'g2', friendId: 'other' }], ...(onUserDoc ? { reachOuts: [{ friendId: 'dup' }] } : {}) });
    writes.push(['guests', path.join('/'), out]);
  },
}));
const trashFriends = vi.fn(async () => []);
vi.mock('./friendTrash', () => ({ trashFriends: (...a) => trashFriends(...a) }));

const { commitFriendMerge } = await import('./friendMergeWrite');

describe('commitFriendMerge', () => {
  it('writes the kept contact, repoints the guest list, then trashes the duplicate', async () => {
    const primary = { id: 'keep', name: 'Ann Keeper', email: 'ann@x.test' };
    const dup = { id: 'dup', name: 'Ann K', phone: '555' };
    const merged = await commitFriendMerge('u1', [primary, dup, { id: 'kid', linkedTo: 'dup' }], primary, [dup], {});
    expect(merged.name).toBe('Ann Keeper');
    expect(writes.map((w) => `${w[0]} ${w[1]}`)).toEqual(['set users/u1/friends/keep', 'update users/u1/friends/kid', 'guests users/u1']);
    expect(writes[2][2].lists.weddingContacts.next).toEqual([{ id: 'g1', friendId: 'keep' }, { id: 'g2', friendId: 'other' }]);
    expect(writes[2][2].lists.weddingContactsV2).toBeUndefined();
    expect(writes[2][2].extra.reachOuts).toEqual([{ friendId: 'keep' }]);
    expect(trashFriends).toHaveBeenCalledWith(['dup'], 'merged into Ann Keeper');
  });

  it('once the wedding has moved, repoints its guests there and Reach Out on the user document', async () => {
    writes.length = 0;
    weddingPath = ['weddings', 'u1'];
    const primary = { id: 'keep', name: 'Ann Keeper' };
    await commitFriendMerge('u1', [], primary, [{ id: 'dup', name: 'Ann K' }], {});
    weddingPath = ['users', 'u1'];
    const guests = writes.find((w) => w[0] === 'guests');
    expect(guests[1]).toBe('weddings/u1');
    expect(guests[2].lists.weddingContacts.next[0].friendId).toBe('keep');
    expect(guests[2].extra).toEqual({});
    expect(writes.find((w) => w[0] === 'tx')).toEqual(['tx', 'users/u1', { reachOuts: [{ friendId: 'keep' }] }]);
  });

  it('fails without losing anyone when the trash cannot be reached', async () => {
    trashFriends.mockRejectedValueOnce(new Error('offline'));
    await expect(commitFriendMerge('u1', [], { id: 'keep', name: 'A' }, [{ id: 'dup', name: 'B' }], {})).rejects.toThrow('offline');
  });
});
