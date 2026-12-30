import { describe, it, expect, vi } from 'vitest';

const docs = { 'users/u1/textCounts/2026': { a: { '2026-12-30': 2 } }, 'users/u1/textCounts/2025': { a: { '2025-12-31': 1 }, b: { '2025-01-01': 3 } }, 'users/u2/textCounts/2026': { z: { '2026-01-01': 9 } } };
vi.mock('firebase-admin/app', () => ({ initializeApp: vi.fn(), cert: vi.fn(), getApps: () => [{}] }));
vi.mock('firebase-admin/auth', () => ({ getAuth: () => ({ verifyIdToken: async (t) => { if (t !== 'good') throw new Error('bad'); return { uid: 'u1' }; } }) }));
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => ({ doc: (p) => ({ get: async () => ({ exists: p in docs, data: () => docs[p] }) }) }) }));
const { default: handler } = await import('./text-trends.js');
const call = async (token) => {
  const res = { setHeader() {}, status(c) { res.code = c; return res; }, json(b) { res.body = b; return res; } };
  await handler({ method: 'GET', headers: { authorization: `Bearer ${token}` } }, res);
  return res;
};

describe('/api/text-trends', () => {
  it('joins the years, for the signed-in user only', async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-30T12:00:00Z'));
    const r = await call('good');
    vi.useRealTimers();
    expect(r.body).toEqual({ counts: { a: { '2026-12-30': 2, '2025-12-31': 1 }, b: { '2025-01-01': 3 } } });
  });
  it('refuses without a sign-in', async () => {
    const r = await call('nope');
    expect([r.code, r.body.counts]).toEqual([401, undefined]);
  });
});
