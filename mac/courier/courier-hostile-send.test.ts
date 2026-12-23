import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { exampleDisplay } from '../../format/example-display.ts';
import { stage1World } from './fake-site.ts';

// F2: something that cannot be written at state/.send, planted while the run is on, must not make the courier delete the outbox or record a good
// display as refused. A plutil stand-in replaces .send, at its first start while .send is there as a plain file, with a FIFO, a link or a folder.
// The display is then refused for the file's sake (nothing is recorded), the first outbox file's .send cannot be written (every outbox file is kept)
// and the run stops there: no later call is made (the waiting call is the first of them).

const REPLY = '1700000000002-0123abcd-reply.json';
const RECEIPT = '1700000000003-0123abcd-receipt.json';
const MSG = '0123abcd-4567-89ab-cdef-0123456789ab';
const VICTIM = 'victim text\n';

type Plant = 'a FIFO' | 'a link' | 'a folder';
const PLANTS: Plant[] = ['a FIFO', 'a link', 'a folder'];

const standIn = (root: string, plant: Plant): string => {
  const make = plant === 'a FIFO' ? 'mkfifo .send' : plant === 'a link' ? `ln -s '${join(root, 'victim')}' .send` : 'mkdir .send';
  return `#!/bin/sh
if [ -f .send ] && [ ! -L .send ] && [ ! -e '${join(root, 'planted')}' ]; then
  : > '${join(root, 'planted')}'
  rm -rf .send
  ${make}
fi
exec /usr/bin/plutil "$@"
`;
};

describe('F2: a .send that cannot be written is not a reason to drop the outbox or to refuse a good display', { timeout: 300_000 }, () => {
  it.each(PLANTS)('%s planted mid-run: every outbox file is kept, refused-display.json is untouched and the run stops', (plant) => {
    const w = stage1World();
    writeFileSync(join(w.root, 'victim'), VICTIM);
    w.display();
    w.outbox(REPLY, '{"item":"q-1","text":"hello"}');
    w.outbox(RECEIPT, JSON.stringify({ ids: [MSG] }));
    const r = w.runAs('real', { plutil: standIn(w.root, plant) });
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(existsSync(join(w.root, 'planted'))).toBe(true);
    expect(w.outboxNames()).toEqual([REPLY, RECEIPT]);
    expect(w.stateFile('refused-display.json')).toBeUndefined();
    expect(w.stateFile('sent-display.json')).toBeUndefined();
    expect(w.field('outbox')).toBe('0/2/0');
    expect(w.field('display')).toMatch(/^refused:display:(shape|link)$/);
    expect(w.sent()).toEqual([]);
    expect(readFileSync(join(w.root, 'victim'), 'utf8')).toBe(VICTIM);
    const st = lstatSync(join(w.state, '.send'));
    expect(plant === 'a link' ? st.isSymbolicLink() : plant === 'a folder' ? st.isDirectory() : st.isFIFO()).toBe(true);
  });

  it('with nothing planted the same world sends, as before', () => {
    const w = stage1World();
    w.display(exampleDisplay);
    w.outbox(REPLY, '{"item":"q-1","text":"hello"}');
    w.outbox(RECEIPT, JSON.stringify({ ids: [MSG] }));
    w.run();
    expect(w.sent()).toEqual(['PUT display', 'POST replies', 'POST receipts', 'GET waiting']);
    expect(w.outboxNames()).toEqual([]);
    expect(w.field('outbox')).toBe('2/0/0');
  });

  it('a display that is itself bad is still recorded as refused, with a plain .send', () => {
    const w = stage1World();
    w.display('{"format":1}');
    w.run();
    expect(w.field('display')).toMatch(/^refused:/);
    expect(w.stateFile('refused-display.json')).toBe('{"format":1}');
  });
});
