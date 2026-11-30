// api/event-email.js: the guest email saved as a Gmail draft with the table in
// it, and the answers that send the page back to the compose link.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const docs = new Map();
const DELETE = Symbol('delete');
const db = {
  doc: (path) => ({
    get: async () => ({ data: () => docs.get(path) }),
    set: async (d) => { docs.set(path, { ...(docs.get(path) || {}), ...d }); },
    delete: async () => { docs.delete(path); },
  }),
};
let refresh = async () => 'access-1';
let gmailReply = { status: 200, json: { id: 'd1', message: { id: 'm1', threadId: 't1' } } };
const gmailCalls = [];

vi.mock('firebase-admin/app', () => ({ initializeApp: vi.fn(), cert: vi.fn(), getApps: () => [{}] }));
vi.mock('firebase-admin/auth', () => ({
  getAuth: () => ({ verifyIdToken: async (t) => { if (t !== 'good') throw new Error('bad'); return { uid: 'u1' }; } }),
}));
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => db, FieldValue: { delete: () => DELETE } }));
vi.mock('../lib/weddingVenueScan.js', () => ({ refreshAccessToken: (...a) => refresh(...a) }));

globalThis.fetch = async (url, opts) => {
  gmailCalls.push({ url, opts });
  return { ok: gmailReply.status < 300, status: gmailReply.status, json: async () => gmailReply.json };
};

const { default: handler, draftUrl } = await import('./event-email.js');

function call(body, auth = 'Bearer good') {
  return new Promise((resolve) => {
    const res = { code: 200, status(c) { this.code = c; return this; }, json(d) { resolve({ status: this.code, body: d }); return this; } };
    handler({ method: 'POST', headers: { authorization: auth }, body }, res);
  });
}
const decode = (raw) => {
  const msg = Buffer.from(raw, 'base64url').toString('utf8');
  const parts = [...msg.matchAll(/Content-Type: (text\/\w+);[^\n]*\r\nContent-Transfer-Encoding: base64\r\n\r\n([\s\S]*?)\r\n--/g)];
  return { headers: msg.split('\r\n\r\n')[0], parts: Object.fromEntries(parts.map(([, t, b]) => [t, Buffer.from(b.replace(/\s/g, ''), 'base64').toString('utf8')])) };
};

const email = { to: ['amy@example.com', 'ben@example.com'], subject: 'You’re invited: Secret Santa', body: 'Hi!\n\nWHO’S INVITED (2)', html: '<div>Hi!</div><table><tr><td>Amy</td></tr></table>' };

beforeEach(() => {
  docs.clear();
  gmailCalls.length = 0;
  refresh = async () => 'access-1';
  gmailReply = { status: 200, json: { id: 'd1', message: { id: 'm1', threadId: 't1' } } };
  docs.set('weddingGmailTokens/u1', { refreshToken: 'r1', email: 'dan@gmail.com' });
});

describe('event-email', () => {
  it('saves a draft with the table as its HTML and opens it in the right inbox', async () => {
    const r = await call(email);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ draftId: 'd1', messageId: 'm1', account: 'dan@gmail.com' });
    expect(r.body.url).toBe('https://mail.google.com/mail/?authuser=dan%40gmail.com#drafts?compose=m1');

    expect(gmailCalls).toHaveLength(1);
    expect(gmailCalls[0].url).toMatch(/\/drafts$/); // a draft — never messages/send
    expect(gmailCalls[0].opts.headers.Authorization).toBe('Bearer access-1');
    const { headers, parts } = decode(JSON.parse(gmailCalls[0].opts.body).message.raw);
    expect(headers).toContain('To: amy@example.com, ben@example.com');
    expect(headers).toContain('Subject: =?UTF-8?B?'); // the curly apostrophe, encoded
    expect(parts['text/html']).toBe(email.html);
    expect(parts['text/plain']).toBe('Hi!\r\n\r\nWHO’S INVITED (2)');
  });

  it('sends the page back to the compose link when there is no Gmail that can draft', async () => {
    docs.delete('weddingGmailTokens/u1');
    expect(await call(email)).toMatchObject({ status: 409, body: { code: 'not_connected' } });

    docs.set('weddingGmailTokens/u1', { refreshToken: 'r1', email: 'dan@gmail.com' });
    gmailReply = { status: 403, json: { error: { message: 'Request had insufficient authentication scopes.' } } };
    expect(await call(email)).toMatchObject({ status: 409, body: { code: 'needs_compose' } });

    refresh = async () => { throw Object.assign(new Error('expired'), { code: 'invalid_grant' }); };
    expect(await call(email)).toMatchObject({ status: 409, body: { code: 'not_connected' } });
    expect(docs.has('weddingGmailTokens/u1')).toBe(false); // forgotten, so Connect is offered
  });

  it('refuses a stranger and a bad request', async () => {
    expect((await call(email, 'Bearer nope')).status).toBe(401);
    expect((await call({ ...email, to: ['not an address'] })).status).toBe(400);
    expect((await call({ ...email, body: '  ' })).status).toBe(400);
    expect(gmailCalls).toHaveLength(0);
  });

  it('opens the first inbox when it doesn’t know which', () => {
    expect(draftUrl('', 'm9')).toBe('https://mail.google.com/mail/u/0/#drafts?compose=m9');
  });
});
