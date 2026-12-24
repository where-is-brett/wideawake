// The system install guide held to the program. A person pastes its two blocks at their administrator
// login, so block 1 must name the installer of this very commit, and no page may send anyone to an old one.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(import.meta.dirname, '..');
const read = (path: string): string => readFileSync(join(ROOT, path), 'utf8');
// The origins check is not part of the public copy, so it is loaded by its path and only where it is.
const ORIGINS = join(import.meta.dirname, 'origins.ts');

const GUIDE = read('docs/guide/system-install.md');
const PROGRAM = read('core/install/wideawake-installer');
// Put together here, so that no line of this file is a code-host link of its own.
const GITHUB = ['https://github', 'com'].join('.');
const RAW = ['https://raw', 'githubusercontent', 'com'].join('.');
const OLD_NAME = ['wideawake-install', 'version'].join('-');

// Owner and repository, from the one line of the program that says where a version is published.
const PUBLISHED = PROGRAM.split('\n').find((l) => l.startsWith(`PAGE=${GITHUB}/`))?.slice(`PAGE=${GITHUB}/`.length);
// 0.1.0 is the last release without this installer, so until VERSION moves the guide is for the next one.
const inRepo = read('VERSION').trim();
const VERSION = inRepo === '0.1.0' ? '0.2.0' : inRepo;

const fenced = [...GUIDE.matchAll(/^```sh\n([\s\S]*?)^```$/gm)].map((m) => m[1]);

// The two hosts without their scheme, since a person types an address as readily with none.
const HOSTS = [GITHUB, RAW].map((h) => h.slice('https://'.length));
const addresses = (page: string): string[] => {
  const hosts = HOSTS.map((h) => h.replaceAll('.', '\\.')).join('|');
  return page.match(new RegExp(`(?:https?://)?(?:www\\.)?(?:${hosts})/[^\\s)>\`'"]*`, 'g')) ?? [];
};
const strayAddresses = (page: string): string[] =>
  addresses(page).filter((a) => {
    const bare = a.replace(/^https?:\/\//, '');
    return !HOSTS.some((h) => bare.startsWith(`${h}/${PUBLISHED}/`)) || !bare.includes(`/refs/tags/v${VERSION}/`);
  });
// The page's own heading line and each command that names a version; a page with no heading line is wrong too.
const otherVersions = (page: string): string[] => {
  const heading = [...page.matchAll(/For Wideawake (\d+\.\d+\.\d+)/g)].map((m) => m[1]);
  const commands = [...page.matchAll(/installer (?:install|remove) ([^\s`]+)/g)].map((m) => m[1]);
  return [...(heading.length > 0 ? heading : ['no version at the top']), ...commands].filter((v) => v !== VERSION);
};

describe('the system install guide', () => {
  it('G1: block 1 is the agreed text, with the hash of the installer in this commit', () => {
    const hash = createHash('sha256').update(readFileSync(join(ROOT, 'core/install/wideawake-installer'))).digest('hex');
    const block = [
      "/bin/sh <<'BLOCK'",
      'set -eu',
      'd=$(/usr/bin/mktemp -d)',
      'cd "$d"',
      `/usr/bin/curl -fsS -o installer ${RAW}/${PUBLISHED}/refs/tags/v${VERSION}/core/install/wideawake-installer`,
      `echo '${hash}  installer' | /usr/bin/shasum -a 256 -c`,
      '/usr/bin/sudo /bin/sh -p ./installer adopt',
      'BLOCK',
      '',
    ].join('\n');
    expect(PUBLISHED).toBeDefined();
    expect(fenced.filter((b) => b.includes("<<'BLOCK'"))).toEqual([block]);
  });

  it('G2: both blocks, the address of the page and every command name one version', () => {
    expect(fenced).toContain(`sudo /usr/local/lib/wideawake/installer install ${VERSION} --node "$(command -v node)"\n`);
    expect(fenced.join('')).toContain(`/refs/tags/v${VERSION}/core/install/wideawake-installer\n`);
    expect(GUIDE).toContain(`${GITHUB}/${PUBLISHED}/blob/refs/tags/v${VERSION}/docs/guide/system-install.md`);
    expect(otherVersions(GUIDE)).toEqual([]);
  });

  it('G3: every GitHub address on the page is the publisher’s, at this release’s tag in full', () => {
    expect(addresses(GUIDE).length).toBeGreaterThan(1);
    expect(strayAddresses(GUIDE)).toEqual([]);
  });

  // Each of these is a page a person could be given by a careless edit; the two rows above must refuse it.
  const changed = (from: string, to: string): string => {
    expect(GUIDE).toContain(from);
    return GUIDE.replaceAll(from, to);
  };
  const OTHER = '99.0.0';

  it.each([
    ['another version in the command that removes', () => changed(`installer remove ${VERSION}`, 'installer remove 0.1.0')],
    ['another version at the top', () => changed(`For Wideawake ${VERSION}`, `For Wideawake ${OTHER}`)],
    ['one more command that installs another', () => `${GUIDE}\n\`sudo /usr/local/lib/wideawake/installer install ${OTHER}\`\n`],
  ])('G2 refuses %s', (_, page) => {
    expect(otherVersions(page())).not.toEqual([]);
  });

  it.each([
    ['the change log of another version', () => changed(`v${VERSION}/CHANGELOG.md`, `v${OTHER}/CHANGELOG.md`)],
    ['the installer of another version', () => changed(`blob/refs/tags/v${VERSION}/core/`, `blob/refs/tags/v${OTHER}/core/`)],
    ['the change log of another owner', () => changed(`${PUBLISHED}/blob/refs/tags/v${VERSION}/CHANGELOG`, `someone-else/wideawake/blob/refs/tags/v${VERSION}/CHANGELOG`)],
    ['the installer of another owner', () => changed(`${PUBLISHED}/blob/refs/tags/v${VERSION}/core/`, `someone-else/wideawake/blob/refs/tags/v${VERSION}/core/`)],
    ['a short address with no https', () => `${GUIDE}\n${GITHUB.replace('https://', '')}/${PUBLISHED}/blob/v${VERSION}/CHANGELOG.md\n`],
  ])('G3 refuses %s', (_, page) => {
    expect(strayAddresses(page())).not.toEqual([]);
  });

  it('G4: no exported page names the old installer, but for the note on 0.1.0', async ({ skip }) => {
    skip(!existsSync(ORIGINS), 'scripts/origins.ts, which says what is exported, is not in this copy');
    const { EXPORTED_INSIDE, NOT_EXPORTED } = (await import(/* @vite-ignore */ ORIGINS)) as Record<'EXPORTED_INSIDE' | 'NOT_EXPORTED', readonly string[]>;
    const exported = (path: string): boolean =>
      EXPORTED_INSIDE.some((e) => path.startsWith(e)) || !NOT_EXPORTED.some((e) => (e.endsWith('/') ? path.startsWith(e) : path === e));
    const pages = execFileSync('git', ['ls-files', '-z', '--', '*.md'], { cwd: ROOT, encoding: 'utf8' })
      .split('\0')
      .filter((p) => p !== '' && exported(p));
    expect(pages).toContain('docs/guide/system-install.md');
    const named = pages.flatMap((path) =>
      read(path)
        .split('\n')
        .filter((l) => l.includes(OLD_NAME))
        .map((line) => ({ path, note: path === 'docs/design/versions.md' && line.includes('0.1.0') })),
    );
    expect(named).toEqual([{ path: 'docs/design/versions.md', note: true }]);
  });
});
