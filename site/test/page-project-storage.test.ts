// @vitest-environment happy-dom
// The page's two databases are the project's own under /p/<id>/; at / they keep today's names, so an enrolled phone keeps its key.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HOST } from './answer-chains.ts';
import { fakeIdb } from './fake-idb.ts';
import { deviceKeyGet, deviceKeyMake, heldPut, useIdbFactory } from '../public/app/device-key.js';

const FROM = '2026-12-03T10:00:00Z';
const rec = { id: 'A'.repeat(20) + '000001', item: 'v2-tap', choice: 'proposed', text: 'Yes', at: 1, state: 'held' } as const;
const at = (path: string) => (window as unknown as { happyDOM: { setURL(u: string): void } }).happyDOM.setURL(`https://${HOST}${path}`);

let opened: string[];
function setUp() {
  const fake = fakeIdb();
  opened = [];
  const open = fake.factory.open.bind(fake.factory);
  fake.factory.open = (name: string, version?: number) => {
    opened.push(name);
    return open(name, version);
  };
  useIdbFactory(fake.factory);
  return fake;
}
const names = () => [...new Set(opened)].sort();

/** Makes a device key and keeps it under the page's present path. */
async function keepKey(): Promise<string> {
  const made = await deviceKeyMake();
  expect(await made?.keep(FROM)).toBe(true);
  return made!.publicKey;
}

beforeEach(() => at('/'));
afterEach(() => {
  useIdbFactory(null);
  at('/');
});

describe('browser storage by project', () => {
  it("the single form keeps today's names", async () => {
    setUp();
    expect(await heldPut(rec)).toBe(true);
    await keepKey();
    expect(await deviceKeyGet()).not.toBeNull();
    expect(names()).toEqual(['answering', 'answering-device']);
  });

  it("a project's page keeps its own", async () => {
    setUp();
    at('/p/alpha/');
    expect(await heldPut(rec)).toBe(true);
    await keepKey();
    expect(await deviceKeyGet()).not.toBeNull();
    expect(names()).toEqual(['answering-device:alpha', 'answering:alpha']);
  });

  it('two projects never share a key', async () => {
    const fake = setUp();
    /** A new page load: the path changes and the module is reset only through `useIdbFactory`; the stored data stays. */
    const load = (path: string) => {
      at(path);
      useIdbFactory(fake.factory);
    };
    load('/p/alpha/');
    const key = await keepKey();
    expect((await deviceKeyGet())?.publicKey).toBe(key);
    load('/p/beta/');
    expect(await deviceKeyGet()).toBeNull();
    load('/');
    expect(await deviceKeyGet()).toBeNull();
    load('/p/alpha/');
    expect((await deviceKeyGet())?.publicKey).toBe(key);
  });
});
