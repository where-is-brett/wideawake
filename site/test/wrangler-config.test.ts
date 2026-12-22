import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../', import.meta.url));

// Every configuration present: the example adapters' and the live ones (the live folder may be missing).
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
const all: [string, boolean][] = [...examples.map((p): [string, boolean] => [p, false]), ...live.map((p): [string, boolean] => [p, true])];

function valueIn(text: string, key: string): string {
  const m = text.match(new RegExp(`^${key}\\s*=\\s*"([^"]*)"`, 'm'));
  return m ? m[1]! : '';
}

function strayWranglerFiles(): string[] {
  const base = join(repo, 'adapters');
  if (!existsSync(base)) return [];
  const found: string[] = [];
  const walk = (dir: string, rel: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name === 'node_modules') continue;
      const here = `${rel}/${e.name}`;
      if (e.isDirectory()) walk(join(dir, e.name), here);
      else if (e.name.startsWith('wrangler.') && !/^adapters\/[^/]+\/deploy\/wrangler\.toml$/.test(here)) found.push(here);
    }
  };
  walk(base, 'adapters');
  return found.sort();
}

it('has no wrangler file under an adapter other than adapters/<n>/deploy/wrangler.toml', () => {
  expect(strayWranglerFiles()).toEqual([]);
});

describe.each(all)('wrangler.toml at %s', (rel, isLive) => {
  const text = readFileSync(join(repo, rel), 'utf8');
  const value = (key: string) => valueIn(text, key);

  it('keeps the public doors shut', () => {
    expect(text).toMatch(/^workers_dev = false$/m);
    expect(text).toMatch(/^preview_urls = false$/m);
    expect(text).toMatch(/^run_worker_first = true$/m);
  });

  it('has none of the Mac-side settings', () => {
    for (const word of ['MAC_ROUTES', 'CHAT', 'READERS', 'MAC_KEY_ID', 'ACCESS_AUD_MAC', 'ANSWERS', 'CHECK_OFF', 'REGISTRATION', 'ANSWER_KEY', 'SITE_HOST']) {
      expect(text).not.toContain(word);
    }
  });

  it('names the one project under [vars]', () => {
    const vars = text.split(/^\[vars\]$/m)[1]!.split(/^\[/m)[0]!;
    expect(vars).toMatch(/^PROJECT = "[a-z0-9][a-z0-9-]{0,95}"$/m);
    expect(vars.match(/^PROJECT\s*=/gm)).toHaveLength(1);
  });

  if (isLive) {
    it('serves the custom domain', () => {
      expect(text).toMatch(/^routes = \[\{ pattern = "build\.[a-z0-9-]+\.app", custom_domain = true \}\]$/m);
    });

    it('carries the access settings, well shaped', () => {
      expect(value('ACCESS_TEAM_DOMAIN')).toMatch(/^[a-z0-9][a-z0-9-]{0,62}\.cloudflareaccess\.com$/);
      expect(value('ACCESS_AUD_SITE')).toMatch(/^[0-9a-f]{64}$/);
    });

    it('names a real database id', () => {
      expect(value('database_id')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    });
  } else {
    it('carries the reserved example values, exactly', () => {
      expect(text).toMatch(/^routes = \[\{ pattern = "build\.tea-stand\.example", custom_domain = true \}\]$/m);
      expect(value('ACCESS_TEAM_DOMAIN')).toBe('team.example.invalid');
      expect(value('ACCESS_AUD_SITE')).toBe('0'.repeat(64));
      expect(value('database_id')).toBe('00000000-0000-4000-8000-000000000000');
      expect(value('PROJECT')).toBe('tea-stand');
    });
  }
});
