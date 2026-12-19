import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const docs = new Map();
const events = [];
vi.mock('firebase-admin/app', () => ({ initializeApp: vi.fn(), cert: vi.fn(), getApps: () => [{}] }));
vi.mock('firebase-admin/auth', () => ({ getAuth: () => ({ getUserByEmail: async () => ({ uid: 'u1' }) }) }));
vi.mock('firebase-admin/firestore', () => {
  const snap = (data) => ({ exists: data !== undefined, data: () => data });
  return {
    getFirestore: () => ({
      doc: (path) => ({ get: async () => snap(docs.get(path)) }),
      collection: (name) => ({
        doc: (id) => ({ get: async () => snap(docs.get(`${name}/${id}`)) }),
        where: (field, op, value) => ({
          get: async () => ({
            docs: events
              .filter((e) => (op === '==' ? e[field] === value : (e[field] || []).includes(value)))
              .map((e) => ({ id: e.id, data: () => e })),
          }),
        }),
      }),
    }),
  };
});

const { default: handler } = await import('./plans-grid-export.js');

function run(query) {
  return new Promise((resolve) => {
    const res = { status(code) { this.code = code; return this; }, json(body) { resolve({ code: this.code, body }); return this; } };
    handler({ method: 'GET', query }, res);
  });
}

const googleCalls = [];
function fakeFetch({ googleFails = false } = {}) {
  return vi.fn(async (url) => {
    const u = String(url);
    const ok = (body) => ({ ok: true, status: 200, json: async () => body });
    if (u.includes('open-meteo')) return ok({ daily: { time: [], weather_code: [] } });
    if (u.includes('oauth2.googleapis.com')) return googleFails ? { ok: false, status: 400, json: async () => ({ error: 'invalid_grant' }) } : ok({ access_token: 'at' });
    googleCalls.push(u);
    if (u.includes('calendarList')) return ok({ items: [{ id: 'cal1', backgroundColor: '#123456' }] });
    return ok({ items: [{ summary: 'MRI', start: { dateTime: new Date().toISOString() }, end: { dateTime: new Date().toISOString() } }] });
  });
}

beforeEach(() => {
  globalThis.process.env.PLANS_EXPORT_KEY = 'k';
  docs.clear();
  events.length = 0;
  googleCalls.length = 0;
});
afterEach(() => vi.unstubAllGlobals());

describe('plans-grid-export', () => {
  it('needs the key', async () => {
    vi.stubGlobal('fetch', fakeFetch());
    expect((await run({ key: 'nope' })).code).toBe(401);
  });

  it('answers a grid with Google off when nothing is saved', async () => {
    vi.stubGlobal('fetch', fakeFetch());
    const { code, body } = await run({ key: 'k' });
    expect(code).toBe(200);
    expect(body.sources.google).toBe('off');
    expect(body.grid.weeks).toHaveLength(3);
    expect(googleCalls).toHaveLength(0);
  });

  it('reads the saved calendars and puts their events on the grid', async () => {
    docs.set('plansCalendarTokens/u1', { refreshToken: 'r', selectedIds: ['cal1'] });
    const now = new Date();
    events.push({ id: 'e1', createdBy: 'u1', title: 'Dinner party', stage: 'finalized', date: now });
    vi.stubGlobal('fetch', fakeFetch());
    const { body } = await run({ key: 'k' });
    expect(body.sources.google).toBe('ok');
    const days = body.grid.weeks.flatMap((w) => w.days);
    const todayCell = days.find((d) => d.today);
    expect(todayCell.events[0]).toMatchObject({ title: 'MRI', color: '#123456' });
    expect(todayCell.rally).toEqual([{ title: 'Dinner party', repeating: false }]);
  });

  it('still answers the grid when Google refuses the token', async () => {
    docs.set('plansCalendarTokens/u1', { refreshToken: 'r', selectedIds: ['cal1'] });
    vi.stubGlobal('fetch', fakeFetch({ googleFails: true }));
    const { body } = await run({ key: 'k' });
    expect(body.sources.google).toBe('invalid_grant');
    expect(body.grid.weeks).toHaveLength(3);
  });
});
