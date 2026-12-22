import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkTimeZone } from '../../format/contract.js';

// Every deployable configuration carries a DAY_TIME_ZONE the contract accepts; the example's is UTC.

const repo = fileURLToPath(new URL('../../', import.meta.url));

function configsUnder(folder: string): string[] {
  const base = join(repo, folder);
  if (!existsSync(base)) return [];
  return readdirSync(base)
    .sort()
    .map((d) => `${folder}/${d}/deploy/wrangler.toml`)
    .filter((rel) => existsSync(join(repo, rel)));
}

const examples = configsUnder('examples/adapters');
const live = configsUnder('adapters');

function dayZone(rel: string): string | null {
  const text = readFileSync(join(repo, rel), 'utf8');
  const vars = text.split(/^\[vars\]$/m)[1]!.split(/^\[/m)[0]!;
  const m = vars.match(/^DAY_TIME_ZONE\s*=\s*"([^"]*)"$/m);
  return m ? m[1]! : null;
}

it('finds the configurations', () => {
  expect(examples.length).toBeGreaterThan(0);
});

describe.each([...examples, ...live])('wrangler.toml at %s', (rel) => {
  it('carries a DAY_TIME_ZONE that checkTimeZone accepts', () => {
    const zone = dayZone(rel);
    expect(zone).not.toBeNull();
    expect(checkTimeZone(zone)).toBe(zone);
  });
});

describe.each(examples)('the example at %s', (rel) => {
  it('is on UTC', () => {
    expect(dayZone(rel)).toBe('UTC');
  });
});
