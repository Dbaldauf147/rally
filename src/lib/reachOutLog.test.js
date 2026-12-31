import { describe, it, expect } from 'vitest';
import { friendFor, withReachOut } from './reachOutLog.js';

const friends = [{ id: 'a', name: 'Sam Lee' }, { id: 'b', name: 'Alex Kim' }, { id: 'c', name: 'alex  kim' }, { id: 'd', name: 'Jo Park' }];

describe('friendFor', () => {
  it('uses the link, then an exact name', () => {
    expect(friendFor({ name: 'Mom', friendId: 'a' }, friends).id).toBe('a');
    expect(friendFor({ name: ' jo park ' }, friends).id).toBe('d');
  });
  it('never guesses', () => {
    expect(friendFor({ name: 'Sam L' }, friends)).toBeNull();
    expect(friendFor({ name: 'Alex Kim' }, friends)).toBeNull(); // two of them
    expect(friendFor({ name: 'Jo Park', friendId: 'gone' }, friends)).toBeNull();
    expect(friendFor({ name: '' }, [{ id: 'x', name: '' }])).toBeNull();
  });
});

describe('withReachOut', () => {
  const before = { id: '1', name: 'Sam', done: false, lastReachOut: '2026-12-01', note: 'x' };
  it('stamps the day and logs how, once a day', () => {
    const once = withReachOut(before, '2026-12-30', 'Text');
    expect(once).toMatchObject({ done: true, lastReachOut: '2026-12-30', note: 'x', history: [{ date: '2026-12-30', how: 'Text' }] });
    expect(withReachOut(once, '2026-12-30', 'Text').history).toHaveLength(1);
    expect(withReachOut(once, '2026-12-30', 'Call').history).toHaveLength(2);
  });
  it('keeps the newest twenty', () => {
    const c = { history: Array.from({ length: 20 }, (_, i) => ({ date: `old${i}`, how: '' })) };
    const h = withReachOut(c, '2026-12-30', 'Call').history;
    expect([h.length, h[0].how]).toEqual([20, 'Call']);
  });
});
