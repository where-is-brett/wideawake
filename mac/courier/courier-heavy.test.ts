import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { answerId } from './answers-body.ts';
import { passThroughPlutil, runZsh, writeStandIn } from './harness.ts';
import type { Stops } from './harness.ts';
import { exampleDisplay } from '../../format/example-display.ts';
import { stage1World } from './fake-site.ts';

// The courier fetches /mac/heavy: approvals the site holds become files in spool/heavy, and one receipt names them.
// Nothing here reaches a network; the site is the curl stand-in of fake-site.ts.

const PROJECT = 'example-project';
const b64 = (n: number, c = 'A') => c.repeat(n);

type Approval = Record<string, unknown>;

const approval = (i: number, over: Approval = {}): Approval => ({
  id: answerId(i),
  project: PROJECT,
  action: 'ship-it',
  params: { branch: 'main', target: `thing-${i}` },
  text: ['Ship the thing?', `Number ${i}`],
  textHash: 'c'.repeat(64),
  from: '2026-12-09T10:00:00.000Z',
  authenticatorData: b64(50),
  clientDataJSON: 'eyJ0eXBlIjoid2ViYXV0aG4uZ2V0In0',
  signature: b64(86),
  ...over,
});

const heavyBody = (list: Approval[]) => JSON.stringify({ approvals: list });
const waitingHeavy = (n: number | string) => `{"messages":0,"answers":0,"pendingKey":0,"heavy":${n}}`;
const names = (dir: string) => (existsSync(dir) ? readdirSync(dir).sort() : []);

/** A world with a display up (so the courier has a project), heavy on in the waiting body, and the given approvals served. */
function withHeavy(list: Approval[] | string, count: number | string = Array.isArray(list) ? list.length : 1, stops: Stops = 'real') {
  const w = stage1World({ extraSettings: ['heavy=on'], stops });
  w.display();
  w.can('GET_mac_waiting.body', waitingHeavy(count));
  w.can('GET_mac_heavy.body', typeof list === 'string' ? list : heavyBody(list));
  w.can('POST_mac_heavy-receipts.code', '204');
  return w;
}

// Every start of plutil in the one run of the 20 full approvals: the small display's check, the waiting reply,
// the approvals' checks and their files, and the receipt.
const PLUTIL_STARTS = 1_488;

const heavyDir = (w: ReturnType<typeof stage1World>) => join(w.spool, 'heavy');

describe('two approvals', { timeout: 120_000 }, () => {
  // A usual delivery of a few approvals: this row keeps the courier's real clock.
  it('give two files, two flagged ids and one receipt naming both', () => {
    const list = [approval(1), approval(2)];
    const w = withHeavy(list);
    const r = w.run();
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.sent()).toEqual(['PUT display', 'GET waiting', 'GET heavy', 'POST heavy-receipts']);
    expect(names(heavyDir(w))).toEqual([`${answerId(1)}.json`, `${answerId(2)}.json`]);
    // Each file is one JSON object, deep-equal to the approval the site served.
    for (const a of list) {
      const text = readFileSync(join(heavyDir(w), `${a.id}.json`), 'utf8');
      expect(JSON.parse(text)).toEqual(a);
    }
    expect(w.spoolFile('flag')).toBe('waiting\n');
    expect((w.stateFile('flagged') ?? '').split('\n').filter((l) => l !== '')).toEqual([answerId(1), answerId(2)]);
    expect(w.field('flag')).toBe('1');
    expect(w.field('heavy')).toBe('2');
    // One receipt, with both ids, built from the checked ids.
    const receipt = w.logFile('bodies.log').split('\n---\n').map((s) => s.trim()).filter((s) => s !== '').pop();
    expect(JSON.parse(receipt!)).toEqual({ ids: [answerId(1), answerId(2)] });
    expect(w.headers()).toContain('POST heavy-receipts Content-Type: application/json');
  });

  it('the waiting call sends Wideawake-Heavy: 1 beside Wideawake-Courier: 2, and the heavy fetch is capped at 1 MiB', () => {
    const w = withHeavy([approval(1)]);
    w.run();
    const heads = w.headers().filter((h) => h.startsWith('GET waiting '));
    expect(heads).toContain('GET waiting Wideawake-Courier: 2');
    expect(heads).toContain('GET waiting Wideawake-Heavy: 1');
    const call = w.calls().find((c) => c.includes('/mac/heavy') && !c.includes('receipts'));
    expect(call).toContain('--max-filesize 1048576');
  });

  it('an empty list writes nothing, posts no receipt and logs 0', () => {
    const w = withHeavy([], 1);
    w.run();
    expect(w.sent()).toEqual(['PUT display', 'GET waiting', 'GET heavy']);
    expect(names(heavyDir(w))).toEqual([]);
    expect(w.field('heavy')).toBe('0');
  });

  it('a second run with the same approvals rewrites the same names and posts the receipt again', () => {
    const list = [approval(1)];
    const w = withHeavy(list);
    w.run();
    w.run();
    expect(names(heavyDir(w))).toEqual([`${answerId(1)}.json`]);
    expect(w.count('POST heavy-receipts')).toBe(2);
    expect(JSON.parse(readFileSync(join(heavyDir(w), `${answerId(1)}.json`), 'utf8'))).toEqual(list[0]);
  });
});

describe('heavy off', { timeout: 120_000 }, () => {
  it('heavy: 0 gives no fetch and a log line without heavy=', () => {
    const w = withHeavy([approval(1)], 0);
    w.run();
    expect(w.sent()).toEqual(['PUT display', 'GET waiting']);
    expect(names(heavyDir(w))).toEqual([]);
    expect(w.lastLine()).not.toContain('heavy=');
    expect(w.field('heavy')).toBeUndefined();
  });

  it('a waiting body without heavy gives no fetch and a log line without heavy=', () => {
    const w = stage1World();
    w.display(exampleDisplay);
    w.can('GET_mac_waiting.body', '{"messages":0,"answers":0,"pendingKey":0}');
    w.run();
    expect(w.sent()).toEqual(['PUT display', 'GET waiting']);
    expect(w.lastLine()).not.toContain('heavy=');
  });

  it('a 404 gives no file and no log line about heavy', () => {
    const w = withHeavy([approval(1)]);
    w.can('GET_mac_heavy.code', '404');
    w.run();
    expect(w.sent()).toEqual(['PUT display', 'GET waiting', 'GET heavy']);
    expect(names(heavyDir(w))).toEqual([]);
    expect(w.lastLine()).not.toContain('heavy=');
    expect(w.stateFile('flagged')).toBeUndefined();
  });

  it('with no heavy line in the settings, a waiting body that carries heavy: 1 gets no heavy fetch and no Wideawake-Heavy header', () => {
    const w = stage1World();
    w.display();
    w.can('GET_mac_waiting.body', waitingHeavy(1));
    w.can('GET_mac_heavy.body', heavyBody([approval(1)]));
    w.can('POST_mac_heavy-receipts.code', '204');
    w.run();
    expect(w.sent()).toEqual(['PUT display', 'GET waiting']);
    expect(w.headers().filter((h) => h.includes('Wideawake-Heavy'))).toEqual([]);
    expect(names(heavyDir(w))).toEqual([]);
    expect(w.count('GET heavy')).toBe(0);
    expect(w.count('POST heavy-receipts')).toBe(0);
    // not asked, so a body carrying heavy is refused as a shape; the logged value is reported
    expect(w.field('waiting')).toBe('error:shape');
    expect(w.field('heavy')).toBeUndefined();
  });

  it('a heavy count in the old-shape waiting body is refused as a shape, and nothing is fetched', () => {
    const w = stage1World({ extraSettings: ['heavy=on'] });
    w.display();
    w.can('GET_mac_waiting.body', '{"messages":0,"heavy":1}');
    w.run();
    expect(w.field('waiting')).toBe('error:shape');
    expect(w.sent()).toEqual(['PUT display', 'GET waiting']);
  });

  it('with heavy off, a heavy count in the old-shape waiting body is refused as a shape too', () => {
    const w = stage1World();
    w.display();
    w.can('GET_mac_waiting.body', '{"messages":0,"heavy":1}');
    w.run();
    expect(w.field('waiting')).toBe('error:shape');
    expect(w.sent()).toEqual(['PUT display', 'GET waiting']);
  });

  it('a heavy count that is not digits is refused as a shape, and nothing is fetched', () => {
    const w = withHeavy([approval(1)], '"1"');
    w.run();
    expect(w.field('waiting')).toBe('error:shape');
    expect(w.sent()).toEqual(['PUT display', 'GET waiting']);
  });
});

describe('--check waiting, which sends no header, still refuses a heavy key', { timeout: 120_000 }, () => {
  it('refused waiting shape', () => {
    const w = stage1World();
    const f = join(w.root, 'waiting.json');
    writeFileSync(f, waitingHeavy(1));
    const r = runZsh(w.copy, ['--check', f, '--kind', 'waiting'], { path: w.path, home: w.home, cwd: w.root });
    expect(r).toMatchObject({ code: 1, out: 'refused waiting shape\n', err: '' });
  });

  it('the new shape without heavy is still taken', () => {
    const w = stage1World();
    const f = join(w.root, 'waiting.json');
    writeFileSync(f, '{"messages":0,"answers":0,"pendingKey":0}');
    const r = runZsh(w.copy, ['--check', f, '--kind', 'waiting'], { path: w.path, home: w.home, cwd: w.root });
    expect(r).toMatchObject({ code: 0, out: 'ok\n', err: '' });
  });
});

describe('a body that fails the check writes nothing, posts no receipt, and logs one refusal', { timeout: 120_000 }, () => {
  const nothing = (w: ReturnType<typeof stage1World>) => {
    expect(names(heavyDir(w))).toEqual([]);
    expect(w.count('POST heavy-receipts')).toBe(0);
    expect(w.stateFile('flagged')).toBeUndefined();
    expect(w.spoolFile('flag')).toBeUndefined();
  };
  const refusals = (w: ReturnType<typeof stage1World>) => w.logText().split('\n').filter((l) => l.includes('heavy=refused'));

  it('an extra key', () => {
    const w = withHeavy([approval(1, { extra: 'x' })]);
    w.run();
    expect(w.field('heavy')).toBe('refused:approvals[0]:shape');
    expect(refusals(w)).toHaveLength(1);
    nothing(w);
  });

  it('a missing key', () => {
    const a = approval(1);
    delete a.signature;
    const w = withHeavy([a]);
    w.run();
    expect(w.field('heavy')).toBe('refused:approvals[0]:shape');
    nothing(w);
  });

  it('21 approvals', () => {
    const w = withHeavy(Array.from({ length: 21 }, (_, i) => approval(i)), 21);
    w.run();
    expect(w.field('heavy')).toMatch(/^refused:approvals:/);
    expect(refusals(w)).toHaveLength(1);
    nothing(w);
  });

  it('20 approvals are taken', () => {
    const w = withHeavy(Array.from({ length: 20 }, (_, i) => approval(i)), 20);
    w.run();
    expect(w.field('heavy')).toBe('20');
    expect(names(heavyDir(w))).toHaveLength(20);
  });

  it('a body over 1 MiB', () => {
    const w = withHeavy([approval(1, { text: ['x'.repeat(1_100_000)] })]);
    w.run();
    expect(w.field('heavy')).toBe('refused:heavy:size');
    expect(refusals(w)).toHaveLength(1);
    nothing(w);
  });

  it('a root with another key', () => {
    const w = withHeavy('{"approvals":[],"more":1}', 1);
    w.run();
    expect(w.field('heavy')).toBe('refused:heavy:shape');
    nothing(w);
  });

  it('an id that is not an answer id', () => {
    const w = withHeavy([approval(1, { id: 'not-an-id' })]);
    w.run();
    expect(w.field('heavy')).toBe('refused:approvals[0].id:shape');
    nothing(w);
  });

  it('the same id twice', () => {
    const w = withHeavy([approval(1), approval(1)]);
    w.run();
    expect(w.field('heavy')).toBe('refused:approvals[1].id:shape');
    nothing(w);
  });

  it('a project that is not the courier\'s', () => {
    const w = withHeavy([approval(1, { project: 'another-project' })]);
    w.run();
    expect(w.field('heavy')).toBe('refused:approvals[0].project:shape');
    nothing(w);
  });

  it('an action that is not an action id', () => {
    const w = withHeavy([approval(1, { action: 'Ship It' })]);
    w.run();
    expect(w.field('heavy')).toBe('refused:approvals[0].action:shape');
    nothing(w);
  });

  it('params with a value that is not a string', () => {
    const w = withHeavy([approval(1, { params: { branch: 3 } })]);
    w.run();
    expect(w.field('heavy')).toBe('refused:approvals[0].params.branch:shape');
    nothing(w);
  });

  it('params that are empty', () => {
    const w = withHeavy([approval(1, { params: {} })]);
    w.run();
    expect(w.field('heavy')).toMatch(/^refused:approvals\[0\]\.params/);
    nothing(w);
  });

  it('a text that is not an array of strings', () => {
    const w = withHeavy([approval(1, { text: 'one line' })]);
    w.run();
    expect(w.field('heavy')).toBe('refused:approvals[0].text:shape');
    nothing(w);
  });

  it('a textHash that is not 64 hex', () => {
    const w = withHeavy([approval(1, { textHash: 'C'.repeat(64) })]);
    w.run();
    expect(w.field('heavy')).toBe('refused:approvals[0].textHash:shape');
    nothing(w);
  });

  it('a from that is not a time', () => {
    const w = withHeavy([approval(1, { from: 'yesterday' })]);
    w.run();
    expect(w.field('heavy')).toBe('refused:approvals[0].from:shape');
    nothing(w);
  });

  it('an assertion field that is not base64url', () => {
    const w = withHeavy([approval(1, { signature: `${b64(85)}+` })]);
    w.run();
    expect(w.field('heavy')).toBe('refused:approvals[0].signature:shape');
    nothing(w);
  });

  it('an assertion field out of its bounds', () => {
    const w = withHeavy([approval(1, { authenticatorData: b64(49) })]);
    w.run();
    expect(w.field('heavy')).toBe('refused:approvals[0].authenticatorData:shape');
    nothing(w);
  });
});

describe('exact values and bounds', { timeout: 120_000 }, () => {
  it('values with a slash, a quote, a backslash, a non-ASCII letter and an emoji are kept exactly', () => {
    const odd = 'a/b "q" back\\slash café \u{1F600} end';
    const a = approval(1, { text: [odd, 'plain'], params: { note: odd, other: 'x/y' } });
    const w = withHeavy([a]);
    w.run();
    expect(w.field('heavy')).toBe('1');
    expect(JSON.parse(readFileSync(join(heavyDir(w), `${answerId(1)}.json`), 'utf8'))).toEqual(a);
  });

  it('a text of 41 lines is refused, and 40 are taken', () => {
    const w = withHeavy([approval(1, { text: Array.from({ length: 41 }, (_, i) => `line ${i}`) })]);
    w.run();
    expect(w.field('heavy')).toBe('refused:approvals[0].text:shape');
    expect(names(heavyDir(w))).toEqual([]);
    expect(w.count('POST heavy-receipts')).toBe(0);
    const ok = withHeavy([approval(1, { text: Array.from({ length: 40 }, (_, i) => `line ${i}`) })]);
    ok.run();
    expect(ok.field('heavy')).toBe('1');
  });

  it('a text of [] is refused', () => {
    const w = withHeavy([approval(1, { text: [] })]);
    w.run();
    expect(w.field('heavy')).toBe('refused:approvals[0].text:shape');
    expect(names(heavyDir(w))).toEqual([]);
  });

  it('params of 9 entries are refused, and 8 are taken', () => {
    const params = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`, 'v']));
    const w = withHeavy([approval(1, { params: params(9) })]);
    w.run();
    expect(w.field('heavy')).toMatch(/^refused:approvals\[0\]\.params/);
    expect(names(heavyDir(w))).toEqual([]);
    expect(w.count('POST heavy-receipts')).toBe(0);
    const ok = withHeavy([approval(1, { params: params(8) })]);
    ok.run();
    expect(ok.field('heavy')).toBe('1');
  });
});

describe('the folder, the project and the receipt',{ timeout: 120_000 }, () => {
  it('a symlinked spool/heavy: nothing fetched or written, no receipt, one refusal line', () => {
    const w = withHeavy([approval(1)]);
    const target = join(w.root, 'elsewhere');
    mkdirSync(target);
    symlinkSync(target, join(w.spool, 'heavy'));
    w.run();
    expect(w.field('heavy')).toBe('error:link');
    expect(w.logText().split('\n').filter((l) => l.includes('heavy=error:link'))).toHaveLength(1);
    expect(w.count('GET heavy')).toBe(0);
    expect(w.count('POST heavy-receipts')).toBe(0);
    expect(names(target)).toEqual([]);
    expect(w.stateFile('flagged')).toBeUndefined();
  });

  it('a file name in spool/heavy that is a link: no receipt, error:link', () => {
    const w = withHeavy([approval(1)]);
    mkdirSync(heavyDir(w), { mode: 0o700 });
    const target = join(w.root, 'victim');
    writeFileSync(target, 'keep');
    symlinkSync(target, join(heavyDir(w), `${answerId(1)}.json`));
    w.run();
    expect(w.field('heavy')).toBe('error:link');
    expect(w.count('POST heavy-receipts')).toBe(0);
    expect(readFileSync(target, 'utf8')).toBe('keep');
  });

  it('no display sent: the courier has no project, nothing is fetched', () => {
    const w = stage1World({ extraSettings: ['heavy=on'] });
    w.can('GET_mac_waiting.body', waitingHeavy(1));
    w.can('GET_mac_heavy.body', heavyBody([approval(1)]));
    w.run();
    expect(w.field('heavy')).toBe('error:project');
    expect(w.count('GET heavy')).toBe(0);
    expect(w.count('POST heavy-receipts')).toBe(0);
  });

  it('a receipt answered other than 204 logs the code, and the files stay', () => {
    const w = withHeavy([approval(1)]);
    w.can('POST_mac_heavy-receipts.code', '500');
    w.run();
    expect(w.field('heavy')).toBe('error:500');
    expect(names(heavyDir(w))).toEqual([`${answerId(1)}.json`]);
  });

  it('another code on the fetch logs the code and writes nothing', () => {
    const w = withHeavy([approval(1)]);
    w.can('GET_mac_heavy.code', '503');
    w.run();
    expect(w.field('heavy')).toBe('error:503');
    expect(names(heavyDir(w))).toEqual([]);
    expect(w.count('POST heavy-receipts')).toBe(0);
  });

  it.each(['401', '403', '429'])('a %s on the fetch stops the run after logging it', (code) => {
    const w = withHeavy([approval(1)]);
    w.can('GET_mac_waiting.body', '{"messages":0,"answers":0,"pendingKey":1,"heavy":1}');
    w.can('GET_mac_heavy.code', code);
    w.run();
    expect(w.field('heavy')).toBe(`error:${code}`);
    expect(w.count('GET pending-key')).toBe(0);
  });

  it('the log fields keep their order: pending, then heavy', () => {
    const w = withHeavy([approval(1)]);
    w.run();
    expect(w.lastLine()).toMatch(/ pending=\S+ wake=\S+ heavy=1 poll=\S+ local=\S+$/);
  });
});

describe('heavy= over the chains of a run, as answers=: the distinct ids the site took a receipt for', { timeout: 120_000 }, () => {
  const withSeq = (seq: number, heavy: number) => `{"messages":0,"answers":0,"pendingKey":0,"heavy":${heavy},"seq":${seq}}`;
  const chains = (w: ReturnType<typeof stage1World>, ...lines: string[]) => w.can('GET_mac_waiting.bodies', `${lines.join('\n')}\n`);
  const world = () => {
    const w = stage1World({ extraSettings: ['heavy=on'] });
    w.display();
    w.can('POST_mac_heavy-receipts.code', '204');
    return w;
  };

  it('two chains that deliver two different approvals log heavy=2', () => {
    const w = world();
    chains(w, withSeq(1, 1), withSeq(2, 1));
    w.can('GET_mac_heavy.bodies', `${heavyBody([approval(1)])}\n${heavyBody([approval(2)])}\n`);
    const r = w.run();
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.count('GET heavy')).toBe(2);
    expect(w.count('POST heavy-receipts')).toBe(2);
    expect(w.field('heavy')).toBe('2');
  });

  it('the same approval delivered by two chains counts once', () => {
    const w = world();
    chains(w, withSeq(1, 1), withSeq(2, 1));
    w.can('GET_mac_heavy.body', heavyBody([approval(1)]));
    w.run();
    expect(w.count('GET heavy')).toBe(2);
    expect(w.field('heavy')).toBe('1');
  });

  it('a later chain with heavy 0 keeps the count of an earlier one', () => {
    const w = world();
    chains(w, withSeq(1, 1), withSeq(2, 0));
    w.can('GET_mac_heavy.body', heavyBody([approval(1)]));
    w.run();
    expect(w.count('GET heavy')).toBe(1);
    expect(w.field('heavy')).toBe('1');
  });

  it('a failed receipt is the run\'s heavy=, ends the run\'s waiting requests and keeps no wait-seq', () => {
    const w = world();
    chains(w, withSeq(1, 1), withSeq(2, 1));
    w.can('GET_mac_heavy.body', heavyBody([approval(1)]));
    w.can('POST_mac_heavy-receipts.code', '500');
    w.run();
    expect(w.count('GET waiting')).toBe(1);
    expect(w.field('heavy')).toBe('error:500');
    expect(w.stateFile('wait-seq')).toBeUndefined();
  });

  it('a failed receipt in a later chain is the run\'s heavy=, not the earlier count', () => {
    const w = world();
    chains(w, withSeq(1, 1), withSeq(2, 1));
    w.can('GET_mac_heavy.bodies', `${heavyBody([approval(1)])}\n${heavyBody([approval(2)])}\n`);
    w.can('POST_mac_heavy-receipts.codes', '204\n500\n');
    w.run();
    expect(w.count('POST heavy-receipts')).toBe(2);
    expect(w.field('heavy')).toBe('error:500');
    expect(w.stateFile('wait-seq')).toBeUndefined();
  });

  it('a later chain whose waiting call is not a 200 fetches nothing on the earlier chain\'s counts', () => {
    const w = world();
    chains(w, withSeq(1, 1));
    w.can('GET_mac_waiting.codes', '200\n503\n');
    w.can('GET_mac_heavy.body', heavyBody([approval(1)]));
    w.run();
    expect(w.count('GET waiting')).toBe(2);
    expect(w.count('GET heavy')).toBe(1);
    expect(w.count('POST heavy-receipts')).toBe(1);
    expect(w.field('waiting')).toBe('error:503');
    expect(w.field('heavy')).toBe('1');
  });

  it('no chain that fetched heavy leaves heavy= out of the line', () => {
    const w = world();
    chains(w, withSeq(1, 0), withSeq(2, 0));
    w.run();
    expect(w.count('GET heavy')).toBe(0);
    expect(w.field('heavy')).toBeUndefined();
  });
});

describe('later cases 1', { timeout: 280_000 }, () => {
  const noFile = (w: ReturnType<typeof stage1World>) => {
    expect(names(heavyDir(w))).toEqual([]);
    expect(w.count('POST heavy-receipts')).toBe(0);
  };

  it('params whose key holds a newline are refused, however the lines split', () => {
    const w = withHeavy([approval(1, { params: { 'a\nb': { x: 1 }, a: 'y', b: 'z' } })]);
    w.run();
    expect(w.field('heavy')).toBe('refused:approvals[0].params:shape');
    noFile(w);
  });

  it.each([
    ['a dot', 'a.b'],
    ['a space', 'a b'],
    ['a capital', 'aB'],
    ['33 characters', `a${'b'.repeat(32)}`],
    ['a leading digit', '1a'],
  ])('a params key with %s is refused', (_n, key) => {
    const w = withHeavy([approval(1, { params: { [key]: 'v' } })]);
    w.run();
    expect(w.field('heavy')).toBe('refused:approvals[0].params:shape');
    noFile(w);
  });

  it('a params key of 32 characters is taken', () => {
    const w = withHeavy([approval(1, { params: { [`a${'b'.repeat(31)}`]: 'v' } })]);
    w.run();
    expect(w.field('heavy')).toBe('1');
  });

  it.each(['401', '403', '429'])('a %s on the receipt stops the run', (code) => {
    const w = withHeavy([approval(1)]);
    w.can('GET_mac_waiting.body', '{"messages":0,"answers":0,"pendingKey":1,"heavy":1}');
    w.can('POST_mac_heavy-receipts.code', code);
    w.run();
    expect(w.field('heavy')).toBe(`error:${code}`);
    expect(w.count('GET pending-key')).toBe(0);
  });

  it('the state temp files are gone after a delivery, after a refusal and with the gate closed', () => {
    const gone = (w: ReturnType<typeof stage1World>) => {
      expect(w.stateFile('.heavy')).toBeUndefined();
      expect(w.stateFile('.heavy-receipt')).toBeUndefined();
    };
    const delivered = withHeavy([approval(1)]);
    delivered.run();
    expect(delivered.field('heavy')).toBe('1');
    gone(delivered);
    const refused = withHeavy([approval(1, { extra: 'x' })]);
    refused.run();
    expect(refused.field('heavy')).toMatch(/^refused:/);
    gone(refused);
    const closed = withHeavy([approval(1)], 0);
    closed.run();
    expect(closed.count('GET heavy')).toBe(0);
    gone(closed);
  });

  it.each(['.heavy', '.heavy-receipt'])('a link at state/%s stops the run before any call', (name) => {
    const w = withHeavy([approval(1)]);
    const target = join(w.root, 'target');
    writeFileSync(target, 'keep');
    symlinkSync(target, join(w.state, name));
    w.run();
    expect(w.field('waiting')).toBe('error:link');
    expect(w.sent()).toEqual([]);
  });

  it('a text line that is not a string is refused at that line', () => {
    const w = withHeavy([approval(1, { text: ['a', 3] })]);
    w.run();
    expect(w.field('heavy')).toBe('refused:approvals[0].text[1]:shape');
    noFile(w);
  });

  it('an extraction that fails after the first file leaves no file and no receipt', () => {
    const fake = `#!/bin/sh\ncase "$*" in *"-extract approvals.1 json"*) exit 1 ;; esac\nexec /usr/bin/plutil "$@"\n`;
    const w = stage1World({ fakes: { plutil: fake }, extraSettings: ['heavy=on'] });
    w.display();
    w.can('GET_mac_waiting.body', waitingHeavy(2));
    w.can('GET_mac_heavy.body', heavyBody([approval(1), approval(2)]));
    w.can('POST_mac_heavy-receipts.code', '204');
    w.run();
    expect(w.field('heavy')).toMatch(/^refused:/);
    noFile(w);
    expect(w.stateFile('flagged')).toBeUndefined();
  });

  it('a waiting call answered other than 200 makes no heavy fetch', () => {
    const w = withHeavy([approval(1)]);
    w.can('GET_mac_waiting.code', '503');
    w.run();
    expect(w.sent()).toEqual(['PUT display', 'GET waiting']);
    expect(w.field('waiting')).toBe('error:503');
    expect(w.lastLine()).not.toContain('heavy=');
  });

  // The clock is lifted: how long this takes is the Mac's load as much as the courier. So this row does not show that
  // such a body is checked within the courier's 20 seconds. The count of plutil starts holds its work instead.
  it('20 full approvals near 1 MiB are taken', () => {
    const full = (i: number) =>
      approval(i, {
        params: Object.fromEntries(Array.from({ length: 8 }, (_, k) => [`key${k}`, `value ${k}`])),
        text: Array.from({ length: 40 }, (_, k) => `${k}`.padEnd(1250, 'x')),
      });
    const list = Array.from({ length: 20 }, (_, i) => full(i));
    const body = heavyBody(list);
    expect(body.length).toBeGreaterThan(1_000_000);
    expect(body.length).toBeLessThan(1_048_576);
    const w = withHeavy(body, 20, 'lifted');
    const log = join(w.root, 'plutil.log');
    writeStandIn(join(w.path, 'plutil'), passThroughPlutil(log));
    w.run();
    expect(w.field('heavy')).toBe('20');
    expect(names(heavyDir(w))).toHaveLength(20);
    expect(JSON.parse(readFileSync(join(heavyDir(w), `${answerId(7)}.json`), 'utf8'))).toEqual(list[7]);
    const starts = readFileSync(log, 'utf8').split('\n').filter((l) => l !== '').length;
    expect(starts).toBeLessThanOrEqual(PLUTIL_STARTS);
  });
});

describe('the heavy count is a text, never a number', () => {
  it('the heavy counts are never computed with: no line that names one is arithmetic, a numeric test, integer, typeset -i or a subscript', () => {
    const code = readFileSync(join(import.meta.dirname, 'courier'), 'utf8')
      .split('\n')
      .filter((l) => !/^\s*#/.test(l));
    const named = code.filter((l) => /\bW_HEAVY\b|\bW_ASKED_HEAVY\b|\$hv\b/.test(l));
    expect(named.length).toBeGreaterThan(0);
    for (const l of named) {
      expect(l, l).not.toMatch(/\(\(|\$\(\(|-(gt|lt|ge|le|eq|ne)\b|\binteger\b|typeset -[a-zA-Z]*i|[A-Za-z_}]\[[^\]]*(W_HEAVY|W_ASKED_HEAVY|\$hv)/);
    }
    expect(code.filter((l) => /typeset -g W_HEAVY/.test(l))).toEqual(['typeset -g W_HEAVY=0 W_ASKED_HEAVY=0']);
  });
});
