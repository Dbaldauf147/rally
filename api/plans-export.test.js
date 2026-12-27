import { describe, it, expect, vi, beforeEach } from 'vitest';

const docs = new Map();
let events = [];
let docFails = false;
vi.mock('firebase-admin/app', () => ({ initializeApp: vi.fn(), cert: vi.fn(), getApps: () => [{}] }));
vi.mock('firebase-admin/auth', () => ({ getAuth: () => ({ getUserByEmail: async () => ({ uid: 'u1' }) }) }));
vi.mock('firebase-admin/firestore', () => ({
  getFirestore: () => ({
    doc: (path) => ({
      get: async () => {
        if (docFails) throw new Error('down');
        return { exists: docs.has(path), data: () => docs.get(path) };
      },
    }),
    collection: () => ({
      where: (field, op, value) => ({
        get: async () => ({
          docs: events
            .filter((e) => (op === '==' ? e[field] === value : (e[field] || []).includes(value)))
            .map((e) => ({ id: e.id, data: () => e })),
        }),
      }),
    }),
  }),
}));

const { default: handler } = await import('./plans-export.js');
const { defaultHolidays } = await import('../src/lib/holidayStore.js');

function run(query) {
  return new Promise((resolve) => {
    const res = { status(code) { this.code = code; return this; }, json(body) { resolve({ code: this.code, body }); return this; } };
    handler({ method: 'GET', query: { key: 'k', start: '2026-12-27', end: '2027-01-03', ...query } }, res);
  });
}

beforeEach(() => {
  globalThis.process.env.PLANS_EXPORT_KEY = 'k';
  docs.clear();
  docFails = false;
  events = [{ id: 'e1', createdBy: 'u1', stage: 'finalized', title: 'Ski', date: '2026-12-29T12:00:00' }];
});

describe('plans-export holidays', () => {
  it('sends the holidays in the window, across the new year, beside the events', async () => {
    const { body } = await run();
    expect(body.holidaysByDay).toEqual({ '2026-12-31': ["New Year's Eve"], '2027-01-01': ["New Year's Day"] });
    expect(body.eventsByDay['2026-12-29'][0].title).toBe('Ski');
  });

  it('uses the saved Holidays list, leaving out ones not ticked for calendars', async () => {
    const list = defaultHolidays().map((h) => (h.name === "New Year's Eve" ? { ...h, calendar: false } : h));
    docs.set('plansCalendarTokens/u1', { holidays: list, refreshToken: 'secret' });
    const { body } = await run();
    expect(body.holidaysByDay).toEqual({ '2027-01-01': ["New Year's Day"] });
    expect(JSON.stringify(body)).not.toContain('secret');
  });

  it('still sends the events when the holidays cannot be read', async () => {
    docFails = true;
    const { code, body } = await run();
    expect(code).toBe(200);
    expect(body.holidaysByDay).toEqual({});
    expect(body.eventsByDay['2026-12-29']).toHaveLength(1);
  });

  it('needs the key', async () => {
    expect((await run({ key: 'nope' })).code).toBe(401);
  });
});
