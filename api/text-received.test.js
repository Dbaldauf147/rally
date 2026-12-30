// Logging a received text, against an in-memory user.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

let user; const writes = [];
const friends = [{ id: 'f1', name: 'Samuel Lee', phone: '(917) 555-0142', email: 'Sam@x.test' }, { id: 'f2', name: 'Jo Park', phone: '212 555 0100' }];
const db = {
  doc: (path) => ({ path, get: async () => ({ exists: !!user, data: () => user }) }),
  batch: () => { const held = []; return { set: (ref, d, o) => { held.push([ref.path, d, o]); }, commit: async () => { writes.push(...held); } }; },
  collection: () => ({ select: () => ({ get: async () => ({ docs: friends.map((f) => ({ id: f.id, data: () => f })) }) }) }),
};
vi.mock('firebase-admin/app', () => ({ initializeApp: vi.fn(), cert: vi.fn(), getApps: () => [{}] }));
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => db, FieldValue: { increment: (n) => `+${n}` } }));
const { default: handler } = await import('./text-received.js');
const { whoTexted, textLogProblems } = await import('../lib/heardFrom.js');

const reachOuts = [{ id: '1', name: 'Sam', friendId: 'f1' }, { id: '2', name: 'Jo Park' }, { id: '3', name: 'Mom' }];
const call = async (body, query = {}, method = 'POST') => {
  const res = { status(c) { res.code = c; return res; }, json(b) { res.body = b; return res; } };
  await handler({ method, query: { uid: 'u1', token: 'secret', tz: 'America/Los_Angeles', ...query }, body }, res);
  return res;
};
beforeEach(() => { user = { textLog: { token: 'secret' }, reachOuts }; writes.length = 0; vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-31T04:00:00Z')); });
afterEach(() => vi.useRealTimers());

describe('whoTexted', () => {
  const who = (s, list = reachOuts) => whoTexted(s, list, friends)?.id ?? null;
  it('knows a person by name, contact name, number or email', () => {
    expect([who('sam'), who('Samuel  Lee'), who('+1 917-555-0142'), who('sam@x.test'), who('2125550100'), who('Mom')]).toEqual(['1', '1', '1', '1', '2', '3']);
  });
  it('matches nobody rather than guess', () => {
    expect([who(''), who('Samu'), who('72345'), who('+1 646 555 0199'), who('Mom', [...reachOuts, { id: '4', name: 'mom' }])]).toEqual([null, null, null, null, null]);
  });
});

describe('textLogProblems', () => {
  const kinds = (list, heard, fr = friends) => Object.fromEntries([...textLogProblems(list, fr, heard)].map(([id, p]) => [id, p.kind]));
  it('flags people with no contact or no number, until a text gets through', () => {
    const fr = [...friends, { id: 'f3', name: 'Al', phone: '555-0100' }];
    const list = [...reachOuts, { id: '4', name: 'Al' }, { id: '5', name: 'Gone', friendId: 'deleted' }];
    expect(kinds(list, {}, fr)).toEqual({ 3: 'unmapped', 4: 'nonumber', 5: 'unmapped' });
    expect(kinds(list, { 3: '2026-12-30', 4: '2026-12-01' }, fr)).toEqual({ 5: 'unmapped' });
  });
  it('flags both people a name or number fits, which whoTexted gives to neither', () => {
    const list = [...reachOuts, { id: '4', name: 'mom' }, { id: '5', name: 'Sammy', friendId: 'f1' }];
    expect(kinds(list, { 3: '2026-12-30' })).toEqual({ 1: 'shared', 3: 'shared', 4: 'shared', 5: 'shared' });
    expect([whoTexted('Mom', list, friends), whoTexted('9175550142', list, friends)]).toEqual([null, null]);
  });
  it('says what two people share, so the right one gets fixed', () => {
    const fr = [{ id: 'b', name: 'Brian B', phone: '6315550101' }, { id: 'a', name: 'Adam E', phone: '+1 631 555 0101' }];
    const why = (adam, dad) => textLogProblems([{ id: 'dad', name: 'Dad', friendId: dad }, { id: 'ae', name: 'Adam E', friendId: adam }], fr).get('dad').with.map((o) => [o.id, o.via]);
    expect(why('b', 'b')).toEqual([['ae', 'contact']]);
    expect(why('a', 'b')).toEqual([['ae', 'number']]);
    expect(textLogProblems([{ id: '1', name: 'Mom' }, { id: '2', name: 'mom' }], fr).get('1').with[0].via).toBe('name');
  });
  it('copes with nothing', () => { expect(textLogProblems(null, null, null).size).toBe(0); });
});

describe('/api/text-received', () => {
  it('logs the day, in your time zone, and never as reaching out', async () => {
    const r = await call({ from: 'Mom', message: 'secret plans' });
    expect(r.body).toEqual({ ok: true, logged: 'Mom' });
    expect(writes).toEqual([
      ['users/u1', { textLog: { lastAt: Date.now(), lastMatched: true }, heardFrom: { 3: '2026-12-30' } }, { merge: true }],
      ['users/u1/textCounts/2026', { 3: { '2026-12-30': '+1' } }, { merge: true }],
    ]);
  });
  it('stores nothing about someone who isn’t on the list', async () => {
    await call({ from: 'A Stranger' });
    expect(writes).toEqual([['users/u1', { textLog: { lastAt: Date.now(), lastMatched: false } }, { merge: true }]]);
  });
  it('refuses a wrong, missing or never-made token, and writes nothing', async () => {
    expect((await call({ from: 'Mom' }, { token: 'nope' })).code).toBe(401);
    expect((await call({ from: 'Mom' }, { token: '' })).code).toBe(401);
    expect((await call({ from: 'Mom' }, { uid: 'a/b' })).code).toBe(401);
    user = { reachOuts };
    expect((await call({ from: 'Mom' }, { token: 'undefined' })).code).toBe(401);
    user = null;
    expect((await call({ from: 'Mom' })).code).toBe(401);
    expect(writes).toEqual([]);
  });
  it('needs a sender, and POST', async () => {
    expect([(await call({})).code, (await call(undefined)).code, (await call({ from: { a: 1 } })).code, (await call({}, {}, 'GET')).code]).toEqual([400, 400, 400, 405]);
  });
});
