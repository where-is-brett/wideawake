import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { base64urlEncode } from '../format/contract.js';
import { exampleDisplay } from '../format/example-display.ts';
import { madeUpKey } from '../format/test-p256.ts';
import type { MadeUpKey } from '../format/test-p256.ts';
import { approvalText, textHash } from '../heavy/proof.js';
import { madeUpAssertion, nodeSha256 } from '../heavy/test-assertion.ts';
import { buildDisplay, runBuild } from './build.ts';
import { adapterFile, loadAdapter } from './registry.ts';
import type { Adapter, AdapterModule } from './registry.ts';
import { runHeavy } from './wideawake-heavy.ts';

// An adapter needs only its time zone and its build. Every part left out gets a default that refuses, so no mix of
// parts that are there and parts that are not ever approves a heavy action. All adapters, keys and hosts are made up.
const HOST = 'dash.example.test';
const PROJECT = 'example';
const ACTION = 'pick-option';
const FROM = '2026-12-09T10:00:00.000Z';
const NOW = Date.parse(FROM) + 30_000;
const TEXT = ['Which way should the page go?', 'Chosen: the second one'];
const ID = '0123456789ABCDEFGHJKMNPQRS';
const PARAMS = { item: 'B1', slot: 'T3', option: '2', rev: 'a1b2c3' };
const LINE = `approved B1: ${TEXT.join(' / ')} (signed ${FROM})`;
const DECLARED = [{ id: ACTION, kind: 'decision', title: 'Decision', params: ['item', 'slot', 'option', 'rev'], lifetimeMs: 86_400_000, runner: null, target: null }];
const OLD_NEWS = { snapshot: null, lines: [{ group: 'one', day: '2026-12-01', text: 'A made-up line' }] };
const NEW_NEWS = { snapshot: { seen: 1 }, lines: [{ group: 'one', day: '2026-12-02', text: 'Another made-up line' }] };

const APPROVAL_PARTS = ['HEAVY_ACTIONS', 'heavyOn', 'heavyGroup', 'heavyText', 'heavyPins'] as const;
const OTHER_PARTS = ['heavy', 'SPOOL', 'MARKER_FOLDERS', 'defaultRepo', 'BARRED_TARGETS'] as const;
const PARTS = [...APPROVAL_PARTS, ...OTHER_PARTS];
type Part = (typeof PARTS)[number] | 'certificates';

const made: string[] = [];
const temp = (prefix: string): string => {
  const d = mkdtempSync(join(tmpdir(), prefix));
  made.push(d);
  return d;
};

const savedRoot = process.env['WIDEAWAKE_ADAPTERS'];
const savedSpool = process.env['WIDEAWAKE_SPOOL'];
let root: string;
let key: MadeUpKey;
let approval: Record<string, unknown>;

beforeAll(async () => {
  root = temp('registry-optional-');
  key = await madeUpKey();
  const hash = await textHash(PROJECT, ACTION, PARAMS, TEXT, nodeSha256);
  const challenge = await nodeSha256(new TextEncoder().encode(approvalText(ID, PROJECT, ACTION, hash, FROM)));
  approval = { id: ID, project: PROJECT, action: ACTION, params: PARAMS, text: TEXT, textHash: hash, from: FROM, ...(await madeUpAssertion(challenge, HOST, key)) };
});
beforeEach(() => {
  process.env['WIDEAWAKE_ADAPTERS'] = root;
  delete process.env['WIDEAWAKE_SPOOL'];
});
afterAll(() => {
  if (savedRoot === undefined) delete process.env['WIDEAWAKE_ADAPTERS'];
  else process.env['WIDEAWAKE_ADAPTERS'] = savedRoot;
  if (savedSpool !== undefined) process.env['WIDEAWAKE_SPOOL'] = savedSpool;
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

// One export line for each part an adapter may leave out.
function partLines(spool = '/made-up/spool'): Record<Part, string> {
  const pins = { hostname: HOST, spki: base64urlEncode(key.spki), project: PROJECT };
  return {
    HEAVY_ACTIONS: `export const HEAVY_ACTIONS = ${JSON.stringify(DECLARED)};`,
    heavyOn: 'export const heavyOn = () => true;',
    heavyGroup: 'export const heavyGroup = (action, params) => params.item ?? null;',
    heavyText: `export const heavyText = async () => ${JSON.stringify(TEXT)};`,
    heavyPins: `export const heavyPins = async () => (${JSON.stringify(pins)});`,
    heavy: 'export const heavy = async () => ({ entries: [], leaveOut: new Set() });',
    SPOOL: `export const SPOOL = ${JSON.stringify(spool)};`,
    MARKER_FOLDERS: "export const MARKER_FOLDERS = ['made-up-marker'];",
    defaultRepo: "export const defaultRepo = '/made-up/repo';",
    BARRED_TARGETS: "export const BARRED_TARGETS = ['docs'];",
    certificates: 'export const certificates = () => null;',
  };
}
const allBut = (name: string, part: Part | null, spool?: string): string[] => {
  const lines = partLines(spool);
  return PARTS.filter((p) => p !== part).map((p) => lines[p]);
};

const BUILD = 'export const build = () => ({ display: {}, news: {} });';
function write(name: string, parts: string[], build = BUILD, into = root): void {
  mkdirSync(join(into, name), { recursive: true });
  writeFileSync(join(into, name, 'index.ts'), ["export const timeZone = 'UTC';", build, ...parts, ''].join('\n'));
}
const load = async (name: string, parts: string[]) => {
  write(name, parts);
  return (await loadAdapter(name))!;
};
const folderName = (prefix: string, part: string): string => `${prefix}-${part.toLowerCase().replaceAll('_', '-')}`;

// One `wideawake heavy` run over the one approval, with the loaded adapter's parts, in a fresh spool.
async function judge(name: string, parts: string[]) {
  const a = await load(name, parts);
  const base = temp('registry-optional-run-');
  const spool = join(base, 'spool');
  mkdirSync(join(spool, 'heavy'), { recursive: true });
  writeFileSync(join(spool, 'heavy', `${ID}.json`), JSON.stringify(approval));
  const out = await runHeavy({
    heavyOn: a.heavyOn,
    heavyGroup: a.heavyGroup,
    HEAVY_ACTIONS: a.HEAVY_ACTIONS,
    heavyText: a.heavyText,
    heavyPins: a.heavyPins,
    project: PROJECT,
    repo: '/made/up/repo',
    spool,
    now: new Date(NOW),
    nowGiven: false,
  });
  return { out, recorded: existsSync(join(base, 'state', 'heavy-ledger')), files: readdirSync(join(spool, 'heavy')) };
}

function expectNothingApproved(r: Awaited<ReturnType<typeof judge>>): void {
  expect(r.out.lines.filter((l) => l.startsWith('approved'))).toEqual([]);
  expect(r.out.lines).toEqual([expect.stringMatching(/^refused /)]);
  expect(r.out.code).toBe(1);
  expect(r.recorded).toBe(false);
  expect(r.files).toEqual([`${ID}.json`]);
}

describe('what an adapter may leave out', () => {
  it('an adapter with only timeZone and build gets every other part, each one refusing', async () => {
    const a = await load('shop', []);
    expect(a.SPOOL).toBe(join(homedir(), 'wideawake', 'shop', 'spool'));
    expect([a.defaultRepo, a.certificates]).toEqual([undefined, undefined]);
    expect([a.MARKER_FOLDERS, a.HEAVY_ACTIONS, a.heavyOn()]).toEqual([[], [], false]);
    expect(await a.heavy({ repo: '/r', now: new Date(0) })).toEqual({ entries: [], leaveOut: new Set() });
    expect([a.heavyGroup('x', {}), await a.heavyText('x', {}, '/r'), await a.heavyPins('/r', '')]).toEqual([null, null, null]);
  });

  // The type check is this row's test: a directive with no error under it fails `npm run typecheck`.
  it('a heavy function that asks for more than it is given is not of the type', async () => {
    const loaded = await load('typed', []);
    const plain: Adapter = { timeZone: 'UTC', build: () => ({ display: exampleDisplay }) };
    const heavyPins = async (_repo: string, _from: string, _host: string, _project: string) => null;
    const heavyText = async (_action: 'only-this', _params: { item: string }, _repo: string) => null;
    // @ts-expect-error: host and project are not always given
    const pinsWritten: Adapter = { ...plain, heavyPins };
    // @ts-expect-error: any action may be asked about
    const textWritten: Adapter = { ...plain, heavyText };
    // @ts-expect-error: host and project are not always given
    const pinsLoaded: AdapterModule = { ...loaded, heavyPins };
    // @ts-expect-error: any action may be asked about
    const textLoaded: AdapterModule = { ...loaded, heavyText };
    expect([pinsWritten, pinsLoaded].map((a) => a.heavyPins)).toEqual([heavyPins, heavyPins]);
    expect([textWritten, textLoaded].map((a) => a.heavyText)).toEqual([heavyText, heavyText]);
  });

  // The type check is this row's test too. A module's exports are no object written in place, so one with an id fits.
  it('id is not a part of the type, and an adapter that exports one still fits', () => {
    const plain: Adapter = { timeZone: 'UTC', build: () => ({ display: exampleDisplay }) };
    const exported = { ...plain, id: 'shop' };
    const taken: Adapter = exported;
    // @ts-expect-error: the folder's name decides
    const written: Adapter = { ...plain, id: 'shop' };
    expect([taken, written]).toEqual([exported, exported]);
  });

  it.each([...PARTS, 'certificates' as const])('a part the adapter has is kept as it is: %s', async (part) => {
    const name = folderName('kept', part);
    const a = await load(name, [partLines()[part]]);
    const own = (await import(/* @vite-ignore */ pathToFileURL(adapterFile(name, 'index.ts')).href)) as Record<string, unknown>;
    expect(own[part]).toBeDefined();
    expect((a as unknown as Record<string, unknown>)[part]).toBe(own[part]);
  });

  it('a part that is there as null is passed on as null', async () => {
    const a = await load('null-part', ['export const MARKER_FOLDERS = null;']);
    expect(a.MARKER_FOLDERS).toBeNull();
  });

  it('an export the interface does not know is still there', async () => {
    const a = await load('extra-export', ["export const EXTRA = 'made-up';"]);
    expect((a as { EXTRA?: unknown }).EXTRA).toBe('made-up');
  });
});

describe('no mix of parts approves', () => {
  it('with every part there, a well-made approval is approved', async () => {
    const r = await judge('every-part', allBut('every-part', null));
    expect(r.out).toEqual({ lines: [LINE], code: 0 });
    expect(r.recorded).toBe(true);
  });

  it('heavyOn alone, true, approves nothing', async () => {
    expectNothingApproved(await judge('only-on', [partLines().heavyOn]));
  });

  it.each(APPROVAL_PARTS)('without %s, all the others there, nothing is approved', async (part) => {
    const name = folderName('without', part);
    expectNothingApproved(await judge(name, allBut(name, part)));
  });

  it.each(OTHER_PARTS)('without %s, all the others there, the approval is judged as with it', async (part) => {
    const name = folderName('without', part);
    const r = await judge(name, allBut(name, part));
    expect(r.out).toEqual({ lines: [LINE], code: 0 });
    expect(r.recorded).toBe(true);
  });
});

// The build of a made-up adapter that shows a real display, with the news line given or left out.
const buildText = (news: string): string => `export const build = () => ({ display: ${JSON.stringify({ ...exampleDisplay, heavy: undefined })}${news} });`;
const buildArgs = (name: string) => ({ project: name, repo: '/made/up/repo', now: new Date(NOW), projectsDir: '/made/up/projects' });

describe('what the build does with the parts', () => {
  it('without heavy, all the others there, the display offers nothing to approve', async () => {
    write('no-offer', allBut('no-offer', 'heavy', temp('registry-optional-spool-')), buildText(''));
    const built = await buildDisplay(buildArgs('no-offer'));
    expect(built).toHaveProperty('prepared');
    if (!('prepared' in built)) return;
    expect(JSON.parse(built.prepared.json)).not.toHaveProperty('heavy');
  });

  it('a build that gives no news keeps the news it was given', async () => {
    const spool = temp('registry-optional-spool-');
    write('quiet', allBut('quiet', null, spool), buildText(''));
    writeFileSync(join(spool, 'news.json'), JSON.stringify(OLD_NEWS));
    for (let run = 0; run < 2; run++) {
      expect(await runBuild(buildArgs('quiet'))).toHaveProperty('sha256');
      expect(JSON.parse(readFileSync(join(spool, 'news.json'), 'utf8'))).toEqual(OLD_NEWS);
    }
  });

  it('a build that gives news writes that, and the next build reads it', async () => {
    const spool = temp('registry-optional-spool-');
    write('gives-news', allBut('gives-news', null, spool), buildText(`, news: ${JSON.stringify(NEW_NEWS)}`));
    writeFileSync(join(spool, 'news.json'), JSON.stringify(OLD_NEWS));
    for (let run = 0; run < 2; run++) {
      expect(await runBuild(buildArgs('gives-news'))).toHaveProperty('sha256');
      expect(JSON.parse(readFileSync(join(spool, 'news.json'), 'utf8'))).toEqual(NEW_NEWS);
    }
  });

  // The news is given as source text, since JSON would drop an undefined snapshot.
  it.each([
    ['null', 'null'],
    ['an empty object', '{}'],
    ['an object whose snapshot is undefined', '{ snapshot: undefined, lines: [] }'],
    ['a line without text', "{ snapshot: null, lines: [{ group: 'one', day: '2026-12-01' }] }"],
    ['a snapshot that is a string', "{ snapshot: 'seen', lines: [] }"],
  ])('a build that gives news %s is an error, and nothing is written', async (label, source) => {
    const name = `bad-${label.replaceAll(' ', '-')}`;
    const spool = temp('registry-optional-spool-');
    write(name, allBut(name, null, spool), buildText(`, news: ${source}`));
    const before = JSON.stringify(OLD_NEWS, null, 2);
    writeFileSync(join(spool, 'news.json'), before);
    expect(await runBuild(buildArgs(name))).toEqual({ error: "the adapter's news is not in the expected shape; nothing was written" });
    expect(readFileSync(join(spool, 'news.json'), 'utf8')).toBe(before);
    expect(existsSync(join(spool, 'display.json'))).toBe(false);
    if (source !== 'null') return;
    write('good-after', allBut('good-after', null, spool), buildText(''));
    expect(await runBuild(buildArgs('good-after'))).toHaveProperty('sha256');
  });
});
