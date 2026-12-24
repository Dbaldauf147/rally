import { describe, it, expect, vi, beforeEach } from 'vitest';

const events = [];
vi.mock('firebase-admin/app', () => ({ initializeApp: vi.fn(), cert: vi.fn(), getApps: () => [{}] }));
vi.mock('firebase-admin/auth', () => ({ getAuth: () => ({ getUserByEmail: async () => ({ uid: 'u1' }) }) }));
vi.mock('firebase-admin/firestore', () => ({
  getFirestore: () => ({
    collection: (name) => ({
      doc: () => ({
        get: async () => ({ exists: name === 'users', data: () => ({ reachOuts: [{ lastReachOut: '2025-03-01' }] }) }),
        collection: () => ({ get: async () => ({ docs: [{ data: () => ({ votes: { a: { vote: 'yes' } } }) }] }) }),
      }),
      where: (field, op, value) => ({
        get: async () => ({ docs: events.filter((e) => (op === '==' ? e[field] === value : (e[field] || []).includes(value))).map((e) => ({ id: e.id, data: () => e })) }),
      }),
    }),
  }),
}));
const { default: handler } = await import('./year-review.js');

function run({ query = { year: '2025' }, key = 'k' } = {}) {
  return new Promise((resolve) => {
    const res = { setHeader() {}, status(code) { this.code = code; return this; }, json(body) { resolve({ code: this.code, body }); } };
    handler({ method: 'GET', query, headers: { 'x-export-key': key } }, res);
  });
}

describe('year-review export', () => {
  beforeEach(() => { process.env.PLANS_EXPORT_KEY = 'k'; events.length = 0; });

  it('refuses without the key, and when none is configured', async () => {
    expect((await run({ key: 'x' })).code).toBe(401);
    expect((await run({ key: '', query: { year: '2025', key: 'k' } })).code).toBe(401);
    process.env.PLANS_EXPORT_KEY = '';
    expect((await run({ key: '' })).code).toBe(503);
  });
  it('asks for a year', async () => {
    expect((await run({ query: {} })).code).toBe(400);
  });
  it('counts an event once however it was found', async () => {
    events.push({ id: 'e1', stage: 'finalized', title: 'Hike', createdBy: 'u1', memberUids: ['u1', 'baldaufdan_gmail_com'], members: { a: { name: 'Ann' } }, date: '2025-05-01T16:00:00Z' });
    const { body } = await run();
    expect(body).toMatchObject({ year: 2025, events: 1, hosted: 1, topPeople: [{ name: 'Ann', count: 1 }], peopleReached: 1 });
  });
});
