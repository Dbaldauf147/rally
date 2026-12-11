import { describe, it, expect } from 'vitest';
import {
  normalizeItems, profileForEditing, profileForSaving, hasProfile,
  insertItem, indentItem, outdentItem, removeItem, moveItem, dropItem,
  parseOutline, mergeParsed, DEFAULT_SECTIONS, lineHint,
  setItemFollowUp, offersFollowUp, followUpsOf, dueFollowUps, clearFollowUp, setFollowUp, followUpWhen,
  setItemDepth, maxDepthAt, previewOf,
} from './friendProfile';

const rows = (...spec) => spec.map(([text, depth], i) => ({ id: `r${i}`, text, depth }));
const shape = (items) => items.map((i) => `${'-'.repeat(i.depth)}${i.text}`);

describe('normalizeItems', () => {
  it('pulls a row back to at most one level under the row above', () => {
    expect(shape(normalizeItems(rows(['Food', 2], ['Omakase', 3], ['Burgers', 1])))).toEqual(['Food', '-Omakase', '-Burgers']);
  });
});

describe('profileForEditing / profileForSaving', () => {
  it('opens a friend with nothing on the default sections', () => {
    expect(profileForEditing(undefined).map((s) => s.title)).toEqual(DEFAULT_SECTIONS);
    expect(DEFAULT_SECTIONS).toEqual(['Likes', 'Things I appreciate', 'Foods', 'Drinks', 'Desserts', 'Places', 'Pains']);
  });

  it('offers the defaults a friend with a stored profile is missing, after their own', () => {
    const opened = profileForEditing([
      { id: 'x', title: 'Sizes', items: rows(['Shoes 9', 0]) },
      { id: 'f', title: 'foods', items: rows(['Omakase', 0]) },
    ]);
    expect(opened.map((s) => s.title)).toEqual(['Sizes', 'foods', 'Likes', 'Things I appreciate', 'Drinks', 'Desserts', 'Places', 'Pains']);
    // Opening and saving untouched stores nothing new.
    expect(profileForSaving(opened).map((s) => s.title)).toEqual(['Sizes', 'foods']);
  });

  it('keeps a Pains section once something is logged in it, and drops it while empty', () => {
    const opened = profileForEditing(undefined);
    expect(profileForSaving(opened)).toEqual([]);
    const logged = opened.map((s) => (s.title === 'Pains' ? { ...s, items: rows(['Bad back', 0], ['Physio on Tuesdays', 1]) } : s));
    expect(profileForSaving(logged).map((s) => [s.title, shape(s.items)])).toEqual([['Pains', ['Bad back', '-Physio on Tuesdays']]]);
  });

  it('asks for what they are dealing with on a Pains line, and a category elsewhere', () => {
    expect(lineHint('Pains', 0)).toMatch(/dealing with/);
    expect(lineHint(' pains ', 1)).toMatch(/Detail/);
    expect([lineHint('Likes', 0), lineHint('Likes', 2), lineHint(undefined, 0)]).toEqual(['Category', 'Detail', 'Category']);
  });

  it('saves only what was written, dropping blank lines and untouched defaults', () => {
    const saved = profileForSaving([
      { id: 'a', title: 'Likes', items: rows(['Sauna', 0], ['  ', 0], ['Plants ', 0]) },
      { id: 'b', title: 'Things I appreciate', items: [] },
      { id: 'c', title: 'Gift sizes', items: [] },
    ]);
    expect(saved.map((s) => [s.title, s.items.map((i) => i.text)])).toEqual([
      ['Likes', ['Sauna', 'Plants']],
      ['Gift sizes', []],
    ]);
    expect(hasProfile(saved)).toBe(true);
    expect(hasProfile([])).toBe(false);
  });
});

describe('editing an outline', () => {
  const likes = rows(['Drinking', 0], ['Coffee', 1], ['Cold brew', 2], ['Tequila', 1], ['Food', 0]);

  it('inserts after a row at its depth, or where told', () => {
    expect(shape(insertItem(likes, 1, { text: 'Tea' }).items)).toEqual(['Drinking', '-Coffee', '-Tea', '--Cold brew', '-Tequila', 'Food']);
    expect(shape(insertItem(likes, 2, { text: 'Hosting', depth: 0 }).items).slice(3)).toEqual(['Hosting', '-Tequila', 'Food']);
    expect(shape(insertItem([], -1, { text: 'x' }).items)).toEqual(['x']);
  });

  it('indents and outdents a row with what is nested under it', () => {
    expect(shape(indentItem(likes, 3))).toEqual(['Drinking', '-Coffee', '--Cold brew', '--Tequila', 'Food']);
    expect(shape(outdentItem(likes, 1))).toEqual(['Drinking', 'Coffee', '-Cold brew', '-Tequila', 'Food']);
    // The first child can't go deeper, and nothing goes past the top.
    expect(indentItem(likes, 1)).toEqual(likes);
    expect(outdentItem(likes, 0)).toEqual(likes);
  });

  it('removes a row and lifts its children rather than deleting them', () => {
    expect(shape(removeItem(likes, 1))).toEqual(['Drinking', '-Cold brew', '-Tequila', 'Food']);
  });

  it('moves a row and its children past a sibling', () => {
    expect(shape(moveItem(likes, 3, -1))).toEqual(['Drinking', '-Tequila', '-Coffee', '--Cold brew', 'Food']);
    expect(shape(moveItem(likes, 0, 1))).toEqual(['Food', 'Drinking', '-Coffee', '--Cold brew', '-Tequila']);
    expect(moveItem(likes, 1, -1)).toEqual(likes); // no sibling above
  });
});

describe('parseOutline', () => {
  it('nests by indentation in whatever unit, stripping bullets', () => {
    const [s] = parseOutline('Working out\n    - Running\n    - Hot yoga\n\nDrinking\n\t• Coffee\n\t\tCold brew\n\t2. Tequila\nSex');
    expect(s.title).toBe('');
    expect(shape(s.items)).toEqual(['Working out', '-Running', '-Hot yoga', 'Drinking', '-Coffee', '--Cold brew', '-Tequila', 'Sex']);
  });

  it('starts a section at a "# " heading', () => {
    const parsed = parseOutline('Sauna\n# Things I appreciate\nHer brain\n  That she is curious');
    expect(parsed.map((p) => [p.title, shape(p.items)])).toEqual([
      ['', ['Sauna']],
      ['Things I appreciate', ['Her brain', '-That she is curious']],
    ]);
  });

  it('merges into the matching section, the pasted-into one, or a new one', () => {
    const start = [
      { id: 'l', title: 'Likes', items: rows(['Golf', 0]) },
      { id: 't', title: 'Things I appreciate', items: [] },
    ];
    const out = mergeParsed(start, parseOutline('Sauna\n# things i appreciate\nHer brain\n# Sizes\nShoes 9'), 'l');
    expect(out.map((s) => [s.title, s.items.map((i) => i.text)])).toEqual([
      ['Likes', ['Golf', 'Sauna']],
      ['Things I appreciate', ['Her brain']],
      ['Sizes', ['Shoes 9']],
    ]);
  });
});

describe('follow-up dates on Pains', () => {
  const pains = (items) => [{ id: 'p', title: 'Pains', items }];
  const back = [
    { id: 'a', text: 'Bad back', depth: 0 },
    { id: 'b', text: 'Physio on Tuesdays', depth: 1, followUp: '2026-11-20' },
    { id: 'c', text: 'Job hunt', depth: 0, followUp: '2026-11-10' },
  ];

  it('is offered on Pains lines only', () => {
    expect([offersFollowUp('Pains'), offersFollowUp(' pains '), offersFollowUp('Likes'), offersFollowUp(undefined)]).toEqual([true, true, false, false]);
  });

  it('sets, changes and clears a date without leaving an empty field behind', () => {
    const set = setItemFollowUp(back, 0, '2026-12-01');
    expect(set[0].followUp).toBe('2026-12-01');
    const cleared = setItemFollowUp(set, 0, '');
    expect('followUp' in cleared[0]).toBe(false);
    expect(setItemFollowUp(back, 9, '2026-12-01')).toEqual(normalizeItems(back));
  });

  it('keeps a date through editing and saving, and drops one that is not a real day', () => {
    expect(indentItem(outdentItem(back, 1), 1)[1].followUp).toBe('2026-11-20');
    expect(moveItem(back, 2, -1)[0]).toMatchObject({ text: 'Job hunt', followUp: '2026-11-10' });
    expect(profileForSaving(pains(back))[0].items.map((i) => i.followUp)).toEqual([undefined, '2026-11-20', '2026-11-10']);
    const junk = normalizeItems([{ id: 'x', text: 'A', depth: 0, followUp: '2026-02-30' }, { id: 'y', text: 'B', depth: 0, followUp: 'soon' }]);
    expect(junk.some((i) => 'followUp' in i)).toBe(false);
  });

  it('lists dated lines soonest first, saying what a nested one is under', () => {
    expect(followUpsOf(pains(back))).toEqual([
      { itemId: 'c', text: 'Job hunt', under: '', date: '2026-11-10' },
      { itemId: 'b', text: 'Physio on Tuesdays', under: 'Bad back', date: '2026-11-20' },
    ]);
    expect(followUpsOf(undefined)).toEqual([]);
  });

  it('flags a follow-up from its day onward, longest-waiting friend first', () => {
    const friends = [
      { id: '1', name: 'Zed', profile: pains(back) },
      { id: '2', name: 'Amy', profile: pains([{ id: 'k', text: 'Knee surgery', depth: 0, followUp: '2026-11-16' }]) },
      { id: '3', name: 'Bo', profile: pains([{ id: 'm', text: 'Move', depth: 0, followUp: '2026-11-17' }]) },
      { id: '4', name: 'Cy' },
    ];
    const due = dueFollowUps(friends, '2026-11-16');
    expect(due.map((x) => [x.friend.name, x.items.map((i) => i.text)])).toEqual([['Zed', ['Job hunt']], ['Amy', ['Knee surgery']]]);
    expect(dueFollowUps(friends, '2026-11-09')).toEqual([]);
    expect(dueFollowUps(friends, '2026-11-20').map((x) => x.friend.name)).toEqual(['Zed', 'Amy', 'Bo']);
  });

  it('marks one done by taking only its date off the stored profile', () => {
    const stored = [{ id: 'p', title: 'Pains', items: back, extra: 1 }, { id: 'l', title: 'Likes', items: [{ id: 'c', text: 'Sauna', depth: 0 }] }];
    const after = clearFollowUp(stored, 'c');
    expect(after[0].items).toEqual([back[0], back[1], { id: 'c', text: 'Job hunt', depth: 0 }]);
    expect(after[0].extra).toBe(1);
    expect(after[1]).toEqual(stored[1]);
    expect(dueFollowUps([{ id: '1', name: 'Zed', profile: after }], '2026-11-16')).toEqual([]);
    expect(clearFollowUp(undefined, 'c')).toEqual([]);
  });

  it('moves one to another day without touching anything else', () => {
    const stored = [{ id: 'p', title: 'Pains', items: back, extra: 1 }, { id: 'l', title: 'Likes', items: [{ id: 'c', text: 'Sauna', depth: 0 }] }];
    const after = setFollowUp(stored, 'c', '2026-12-05');
    expect(after[0].items).toEqual([back[0], back[1], { ...back[2], followUp: '2026-12-05' }]);
    expect(after[0].extra).toBe(1);
    expect(after[1]).toEqual(stored[1]);
    expect(dueFollowUps([{ id: '1', name: 'Zed', profile: after }], '2026-11-19')).toEqual([]);
    expect(setFollowUp(stored, 'c', '')).toEqual(clearFollowUp(stored, 'c'));
  });

  it('says when it came due', () => {
    expect(followUpWhen('2026-11-16', '2026-11-16')).toBe('today');
    expect(followUpWhen('2026-11-02', '2026-11-16')).toBe('since Nov 2');
    expect(followUpWhen('2025-12-30', '2026-01-03')).toBe('since Dec 30, 2025');
  });
});

describe('header / subheader / item levels', () => {
  const list = () => rows(['Food', 0], ['Pasta', 1], ['Cacio e pepe', 2], ['Sushi', 1], ['Outdoors', 0]);

  it('allows at most one level under the row above, and a header first', () => {
    expect(maxDepthAt(list(), 0)).toBe(0);
    expect(maxDepthAt(list(), 1)).toBe(1);
    expect(maxDepthAt(list(), 3)).toBe(3);
    expect(maxDepthAt(list(), 4)).toBe(2);
  });

  it('moves a row and what is under it to the level asked', () => {
    const out = setItemDepth(list(), 1, 0);
    expect(out.map((r) => [r.text, r.depth])).toEqual([['Food', 0], ['Pasta', 0], ['Cacio e pepe', 1], ['Sushi', 1], ['Outdoors', 0]]);
  });

  it('holds a level to what the row above allows', () => {
    expect(setItemDepth(list(), 0, 2)[0].depth).toBe(0);
    expect(setItemDepth(list(), 4, 3)[4].depth).toBe(2);
    expect(setItemDepth(list(), 1, 1)).toEqual(normalizeItems(list()));
  });

  it("won't push a row's children past the deepest level", () => {
    const deep = rows(['A', 0], ['B', 0], ['C', 1], ['D', 2], ['E', 3]);
    expect(setItemDepth(deep, 1, 1).map((r) => r.depth)).toEqual([0, 0, 1, 2, 3]);
  });

  it('sums a section up as its headers and their subheaders', () => {
    expect(previewOf([...list(), { id: 'x', text: '  ', depth: 1 }])).toEqual([
      { id: 'r0', text: 'Food', subs: ['Pasta', 'Sushi'], count: 3 },
      { id: 'r4', text: 'Outdoors', subs: [], count: 0 },
    ]);
  });
});

describe('dropItem', () => {
  const likes = rows(['Food', 0], ['Pasta', 1], ['Cacio e pepe', 2], ['Spa', 1], ['Music', 0], ['Jazz', 1]);

  it('moves a row with what is under it, keeping its level', () => {
    expect(shape(dropItem(likes, 1, 5))).toEqual(['Food', '-Spa', 'Music', '-Pasta', '--Cacio e pepe', '-Jazz']);
    expect(shape(dropItem(likes, 3, 1))).toEqual(['Food', '-Spa', '-Pasta', '--Cacio e pepe', 'Music', '-Jazz']);
    expect(shape(dropItem(likes, 5, 6))).toEqual(shape(likes));
    expect(shape(dropItem(likes, 4, 0))).toEqual(['Music', '-Jazz', 'Food', '-Pasta', '--Cacio e pepe', '-Spa']);
  });

  it('can drop at the end', () => {
    expect(shape(dropItem(likes, 0, 6))).toEqual(['Music', '-Jazz', 'Food', '-Pasta', '--Cacio e pepe', '-Spa']);
  });

  it('pulls a row up to fit where it lands', () => {
    // An item dropped straight under a header becomes a subheader.
    expect(shape(dropItem(likes, 2, 5))).toEqual(['Food', '-Pasta', '-Spa', 'Music', '-Cacio e pepe', '-Jazz']);
    // Nothing but a header can be first.
    expect(shape(dropItem(likes, 1, 0))[0]).toBe('Pasta');
  });

  it('does nothing when dropped into itself', () => {
    expect(dropItem(likes, 1, 2)).toEqual(likes);
    expect(dropItem(likes, 1, 3)).toEqual(likes);
    expect(dropItem(likes, 1, 1)).toEqual(likes);
  });
});
