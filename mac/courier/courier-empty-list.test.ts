import { stage1World } from './fake-site.ts';
import { smallDisplay } from './small-display.ts';

// A file with no bytes, in the place of the list or of a file to send, is refused like any other of a wrong shape. It never ends the run:
// what the Mac has to send still goes out, and the site is still asked for answers.

type World = ReturnType<typeof stage1World>;

const GOOD = '1700000000001-0123abcd-settle.json';
const BYTES = JSON.stringify(smallDisplay);

/** One run with a file to send waiting: it ends well, the file goes out and the site is asked, whatever the list is. */
function goesOn(w: World, display: string): void {
  w.outbox(GOOD, '{"item":"acme-prices"}');
  const [settled, asked] = [w.count('POST settle'), w.count('GET waiting')];
  expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
  expect(w.field('display')).toBe(display);
  expect(w.field('outbox')).toBe('1/0/0');
  expect(w.field('waiting')).toBe('0');
  expect(w.outboxNames()).toEqual([]);
  expect(w.count('POST settle')).toBe(settled + 1);
  expect(w.count('GET waiting')).toBeGreaterThan(asked);
}

describe('a list with nothing in it', { timeout: 120_000 }, () => {
  it.each([['an empty file', ''], ['one newline', '\n']])('%s is refused for its shape, and the run goes on; so does the next one, and a good list goes out after it', (_what, text) => {
    const w = stage1World();
    w.can('GET_mac_waiting.body', '{"messages":0}');
    w.display(text);
    goesOn(w, 'refused:display:shape');
    expect(w.stateFile('refused-display.json')).toBe(text);
    goesOn(w, 'same');
    expect(w.count('PUT display')).toBe(0);
    w.display(BYTES);
    goesOn(w, 'sent');
    expect(w.stateFile('sent-display.json')).toBe(BYTES);
  });

  it('a list that is emptied between two runs is refused, and the one that was sent before stands', () => {
    const w = stage1World();
    w.can('GET_mac_waiting.body', '{"messages":0}');
    w.display(BYTES);
    goesOn(w, 'sent');
    w.display('');
    goesOn(w, 'refused:display:shape');
    expect(w.count('PUT display')).toBe(1);
    expect(w.stateFile('sent-display.json')).toBe(BYTES);
  });
});

describe('a file to send with nothing in it', { timeout: 120_000 }, () => {
  it('is dropped, and the next file goes out in the same run', () => {
    const w = stage1World();
    w.can('GET_mac_waiting.body', '{"messages":0}');
    w.outbox('1700000000000-0123abcd-reply.json', '');
    w.outbox(GOOD, '{"item":"acme-prices"}');
    w.display(BYTES);
    expect(w.run()).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.field('display')).toBe('sent');
    expect(w.field('outbox')).toBe('1/0/1');
    expect(w.outboxNames()).toEqual([]);
    expect(w.count('GET waiting')).toBeGreaterThan(0);
  });
});
