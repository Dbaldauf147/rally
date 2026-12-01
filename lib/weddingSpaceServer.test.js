import { describe, it, expect, vi, beforeEach } from 'vitest';

const docs = new Map();
const db = { doc: (p) => ({ path: p, get: async () => ({ data: () => docs.get(p) }) }) };
let authUsers = {};
vi.mock('firebase-admin/auth', () => ({ getAuth: () => ({ getUser: async (uid) => { if (!authUsers[uid]) throw new Error('no user'); return authUsers[uid]; } }) }));
const { weddingSpaceFor, verifiedEmail } = await import('./weddingSpaceServer.js');

beforeEach(() => {
  docs.clear();
  docs.set('users/dan', { weddingMovedTo: 'weddings/dan', weddingContacts: ['stale'], email: 'baldaufdan@gmail.com' });
  docs.set('weddings/dan', { weddingContacts: ['fresh'], editors: ['joannejyseo@gmail.com'] });
  docs.set('users/jo', { email: 'joannejyseo@gmail.com' });
  docs.set('weddingShares/joannejyseo@gmail.com', { weddingId: 'dan', owner: 'dan' });
  authUsers = { jo: { email: 'JoanneJYSeo@gmail.com', emailVerified: true }, sam: { email: 'sam@x.com', emailVerified: true } };
});

describe('weddingSpaceFor', () => {
  it('the owner gets the moved wedding, not the copy left on their user document', async () => {
    const s = await weddingSpaceFor(db, 'dan');
    expect(s).toMatchObject({ id: 'dan', role: 'owner', base: 'weddings/dan' });
    expect(s.data.weddingContacts).toEqual(['fresh']);
    expect(s.user.email).toBe('baldaufdan@gmail.com');
  });

  it('someone it’s shared with gets that wedding, by their verified address', async () => {
    expect(await weddingSpaceFor(db, 'jo', { email: 'joannejyseo@gmail.com' })).toMatchObject({ id: 'dan', role: 'editor', base: 'weddings/dan' });
    expect(await weddingSpaceFor(db, 'jo')).toMatchObject({ role: 'editor' }); // looked up
    authUsers.jo.emailVerified = false;
    expect(await weddingSpaceFor(db, 'jo')).toMatchObject({ id: 'jo', role: 'legacy' });
  });

  it('a pointer is not enough: the wedding has to list them', async () => {
    docs.set('weddings/dan', { editors: [] });
    expect(await weddingSpaceFor(db, 'jo', { email: 'joannejyseo@gmail.com' })).toMatchObject({ id: 'jo', role: 'legacy', base: 'users/jo' });
  });

  it('the daily jobs ("" email) reach a shared wedding only through its owner', async () => {
    expect(await weddingSpaceFor(db, 'jo', { email: '' })).toMatchObject({ id: 'jo', role: 'legacy' });
  });

  it('anyone else is on their own user document, as before', async () => {
    docs.set('users/sam', { weddingChecklist: [] });
    const s = await weddingSpaceFor(db, 'sam');
    expect(s).toMatchObject({ id: 'sam', role: 'legacy', base: 'users/sam' });
    expect(s.data).toEqual({ weddingChecklist: [] });
  });

  it('only a verified token’s address counts', () => {
    expect(verifiedEmail({ email: 'A@B.com', email_verified: true })).toBe('a@b.com');
    expect(verifiedEmail({ email: 'a@b.com', email_verified: false })).toBe('');
  });
});
