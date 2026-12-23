import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, beforeEach } from 'vitest';
import { base64urlEncode, fingerprint } from '../format/contract.js';
import { madeUpKey } from '../format/test-p256.ts';
import { keysOnThisMac, readKeyFile } from './answer-keys.ts';

// Every file lies in a folder made here, under the system's temporary folder, and the running user
// stands for the owner the reader wants.
const sha256 = async (b: Uint8Array) => createHash('sha256').update(b).digest();
const uid = process.getuid!();

type Key = { fingerprint: string; spki: string };
async function newKey(): Promise<Key> {
  const k = await madeUpKey();
  return { fingerprint: await fingerprint(k.spki, sha256), spki: base64urlEncode(k.spki) };
}
let A: Key;
let B: Key;
beforeAll(async () => {
  A = await newKey();
  B = await newKey();
});

const made: string[] = [];
afterAll(() => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

let base = '';
let file = '';
function folder(path: string): void {
  mkdirSync(path);
  chmodSync(path, 0o755);
}
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'answer-keys-')));
  made.push(base);
  chmodSync(base, 0o755);
  folder(join(base, 'shop'));
  file = join(base, 'shop', 'answer-keys.json');
});

function write(text: string): void {
  writeFileSync(file, text);
  chmodSync(file, 0o644);
}
const put = (value: unknown) => write(JSON.stringify(value));
const ended = () => ({ ...A, from: '2026-01-01', until: '2026-02-01' });
const present = () => ({ ...B, from: '2026-02-01', until: null });
const good = () => put([ended(), present()]);
const read = (owner: number = uid) => readKeyFile(file, { from: base, owner });

const noKeys = () => ({ refusal: `no answer keys on this Mac: ${file}` });
const isLink = (p: string) => ({ refusal: `answer keys refused: ${p} is a link` });
const changeable = (p: string) => ({ refusal: `answer keys refused: ${p} can be changed by others` });
const unreadable = (p: string) => ({ refusal: `answer keys refused: ${p} cannot be read` });
const NOT_A_LIST = { refusal: 'answer keys refused: not a key list' };
const BAD_ID = { refusal: "answer keys refused: the project's id is not one that can have a key file" };

test('a good list gives its keys, the ended one and the present one', async () => {
  good();
  expect(await read()).toEqual({ keys: [ended(), present()] });
});

test('a file of 65536 bytes is still read', async () => {
  const text = JSON.stringify([present()]);
  write(text + ' '.repeat(65536 - text.length));
  expect(await read()).toEqual({ keys: [present()] });
});

test('no file: no answer keys on this Mac', async () => {
  expect(await read()).toEqual(noKeys());
});

test('no folder above the file: no answer keys on this Mac, and the file is named', async () => {
  rmSync(join(base, 'shop'), { recursive: true });
  expect(await read()).toEqual(noKeys());
});

// An id of the right shape would read under /Library, so the 20 characters that pass are the installer's row.
test.each(['Shop', 'shop_2', 'a'.repeat(21), '', '-shop', '../shop', 'shop/x', 'shop\n'])('the id %j cannot have a key file', async (id) => {
  expect(await keysOnThisMac(id)).toEqual(BAD_ID);
});

test('a link in place of the file is refused', async () => {
  good();
  const real = join(base, 'shop', 'real.json');
  writeFileSync(real, JSON.stringify([present()]));
  rmSync(file);
  symlinkSync(real, file);
  expect(await read()).toEqual(isLink(file));
});

test('a link that leads nowhere is a link, not a missing file', async () => {
  symlinkSync(join(base, 'nothing'), file);
  expect(await read()).toEqual(isLink(file));
});

test('a link in place of a folder above is refused, and the folder is named', async () => {
  good();
  rmSync(join(base, 'shop'), { recursive: true });
  folder(join(base, 'real'));
  writeFileSync(join(base, 'real', 'answer-keys.json'), JSON.stringify([present()]));
  symlinkSync(join(base, 'real'), join(base, 'shop'));
  expect(await read()).toEqual(isLink(join(base, 'shop')));
});

test('a folder above that others can write: no keys, and the folder is named', async () => {
  good();
  chmodSync(join(base, 'shop'), 0o775);
  expect(await read()).toEqual(changeable(join(base, 'shop')));
});

test('a folder above that everyone can write is refused', async () => {
  good();
  chmodSync(join(base, 'shop'), 0o757);
  expect(await read()).toEqual(changeable(join(base, 'shop')));
});

test('the folder the checks start at is checked too', async () => {
  good();
  chmodSync(base, 0o775);
  expect(await read()).toEqual(changeable(base));
});

test.each([0o664, 0o646])('a file of mode %i (decimal) that others can write is refused', async (mode) => {
  good();
  chmodSync(file, mode);
  expect(await read()).toEqual(changeable(file));
});

test('another owner is refused, at the first folder checked', async () => {
  good();
  expect(await read(uid + 1)).toEqual(changeable(base));
});

test('a folder in place of the file cannot be read', async () => {
  folder(file);
  expect(await read()).toEqual(unreadable(file));
});

test('a file of 65537 bytes cannot be read', async () => {
  const text = JSON.stringify([present()]);
  write(text + ' '.repeat(65537 - text.length));
  expect(await read()).toEqual(unreadable(file));
});

test('a file with no rights cannot be read', async () => {
  good();
  chmodSync(file, 0o000);
  expect(await read()).toEqual(unreadable(file));
});

test('a FIFO in place of the file is refused at once, never waited on', () => {
  expect(spawnSync('/usr/bin/mkfifo', ['-m', '644', file]).status).toBe(0);
  // In a child with a time limit: an open that waits would hold this process for good.
  const reader = pathToFileURL(join(import.meta.dirname, 'answer-keys.ts')).href;
  const script = `const m = await import(${JSON.stringify(reader)}); process.stdout.write(JSON.stringify(await m.readKeyFile(${JSON.stringify(file)}, { from: ${JSON.stringify(base)}, owner: ${uid} })));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8', timeout: 20_000 });
  expect(r.error, 'the reader waited on the FIFO').toBeUndefined();
  expect(r.signal).toBeNull();
  expect(JSON.parse(r.stdout)).toEqual(unreadable(file));
});

const faults: [string, () => unknown][] = [
  ['an object, not a list', () => present()],
  ['a number', () => 5],
  ['an entry that is null', () => [null]],
  ['an entry that is a list', () => [[]]],
  ['an empty list', () => []],
  ['a fingerprint of another key', () => [{ ...present(), fingerprint: A.fingerprint }]],
  ['a key that is no key', () => [{ ...present(), spki: B.spki.slice(0, 121) }]],
  ['overlapping days', () => [{ ...ended(), until: '2026-02-02' }, present()]],
  ['two keys with no last day', () => [{ ...ended(), until: null }, present()]],
  ['a last day before the first', () => [{ ...ended(), until: '2025-12-31' }]],
  ['a last day that is the first day', () => [{ ...ended(), until: '2026-01-01' }]],
  ['a first day that is no day', () => [{ ...present(), from: '2026-02-30' }]],
  ['a fifth member', () => [{ ...present(), note: 'x' }]],
  ['a missing last day', () => [{ ...B, from: '2026-02-01' }]],
  ['one good entry and one with a fifth member', () => [ended(), { ...present(), note: 'x' }]],
];
test.each(faults)('%s is not a key list', async (_name, value) => {
  put(value());
  expect(await read()).toEqual(NOT_A_LIST);
});

test.each([['nothing', ''], ['no JSON', 'nope'], ['a list cut off', '[']])('%s in the file is not a key list', async (_name, text) => {
  write(text);
  expect(await read()).toEqual(NOT_A_LIST);
});
