// No deploy file here binds the room: the host refuses to roll back past the first deploy that declares a live object,
// and nothing uses one yet. The settings that will bind it stand in the guide.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../', import.meta.url));

const configsIn = (folder: string): string[] =>
  existsSync(join(repo, folder))
    ? readdirSync(join(repo, folder))
        .sort()
        .map((d) => `${folder}/${d}/deploy/wrangler.toml`)
        .filter((rel) => existsSync(join(repo, rel)))
    : [];

const GUIDE = 'docs/guide/live-chat.md';
const examples = configsIn('examples/adapters');
// The folder of a project's own adapters may hold no deploy file, or may be missing.
const others = configsIn('adapters');

const textOf = (rel: string): string => readFileSync(join(repo, rel), 'utf8');
const mainOf = (text: string): string => /^main = "([^"]*)"$/m.exec(text)?.[1] ?? '';
const settingsOf = (text: string): string =>
  text
    .split('\n')
    .filter((line) => !line.trim().startsWith('#'))
    .join('\n');

/** The settings under each heading that names durable objects or exports, comments and blank lines dropped. */
function blocks(text: string): [string, string[]][] {
  const out: [string, string[]][] = [];
  let at: string[] | null = null;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    if (line.startsWith('[')) {
      at = /durable_objects|exports/.test(line) ? [] : null;
      if (at !== null) out.push([line, at]);
    } else at?.push(line);
  }
  return out;
}

it('has deploy files to look at', () => {
  expect(examples.length).toBeGreaterThan(0);
});

describe.each([...examples, ...others])('%s', (rel) => {
  it('switches nothing on: LIVE is given at the deploy', () => {
    expect(textOf(rel)).not.toMatch(/\bLIVE\b/);
  });

  it('declares no live object, and runs the file that exports none', () => {
    const settings = settingsOf(textOf(rel));
    expect(settings).not.toMatch(/durable_objects|exports|migrations/);
    expect(mainOf(settings)).not.toMatch(/worker\.ts$/);
    expect(existsSync(resolve(dirname(join(repo, rel)), mainOf(settings)))).toBe(true);
  });
});

describe('the room in the guide', () => {
  const text = textOf(GUIDE);
  const [bound, deleted] = [...text.matchAll(/^```toml\n([\s\S]*?)^```$/gm)].map((m) => m[1]!);

  it('is bound as ROOM and exported as a stored object, and nothing else is', () => {
    expect(blocks(bound!)).toEqual([
      ['[[durable_objects.bindings]]', ['name = "ROOM"', 'class_name = "Room"']],
      ['[exports.Room]', ['type = "durable-object"', 'storage = "sqlite"']],
    ]);
    expect(blocks(deleted!)).toEqual([['[exports.Room]', ['type = "durable-object"', 'state = "deleted"']]]);
  });

  it('has no migrations, which cannot stand beside exports', () => {
    expect(`${bound}${deleted}`).not.toContain('migrations');
  });

  it('runs the file that exports the room', () => {
    expect(text).toContain('`main` naming `site/src/worker.ts`');
    expect(readFileSync(join(repo, 'site/src/worker.ts'), 'utf8')).toMatch(/^export class Room /m);
  });
});
