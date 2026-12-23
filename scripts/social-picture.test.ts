import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..');
const SCRIPT = 'scripts/social-picture.swift';
const SVG = 'docs/guide/images/social.svg';
const PNG = 'docs/guide/images/social.png';

function chunksOf(png: Buffer): string[] {
  expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  const names: string[] = [];
  for (let at = 8; at < png.length; at += 12 + png.readUInt32BE(at)) names.push(png.toString('latin1', at + 4, at + 8));
  return names;
}

function expectSocialPicture(png: Buffer): void {
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1280, 640]);
  expect(png.length).toBeLessThan(1_000_000);
  // The ground with nothing drawn on it is about 11 KB; with the words it is about 65 KB. This catches a blank
  // picture, not a wrong colour or font: a person looks at the picture after a change.
  expect(png.length).toBeGreaterThan(30_000);
  expect(chunksOf(png).filter((name) => !['IHDR', 'sRGB', 'PLTE', 'IDAT', 'IEND'].includes(name))).toEqual([]);
}

describe('the picture for shared links', () => {
  it('is 1280 by 640, under 1 MB, with no metadata', () => {
    expectSocialPicture(readFileSync(join(root, PNG)));
  });

  it("says the README's name and pitch line, word for word", () => {
    const readme = readFileSync(join(root, 'README.md'), 'utf8').split('\n');
    const words = [...readFileSync(join(root, SVG), 'utf8').matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);
    expect(words[0]).toBe(readme[0].replace(/^# /, ''));
    expect(words.slice(1).join(' ')).toBe(readme[2].replaceAll('**', ''));
  });
});

// The script draws with macOS itself, so these run only where its Swift is installed.
const swift = process.platform === 'darwin' && spawnSync('xcrun', ['--find', 'swift']).status === 0;
// The first run builds the system's modules into a cache the later runs share; a busy machine gets time for it.
describe.skipIf(!swift)('the script that makes it', { timeout: 240_000 }, () => {
  let cache = '';
  const made: string[] = [];
  beforeAll(() => made.push((cache = mkdtempSync(join(tmpdir(), 'social-picture-cache-')))));
  afterAll(() => made.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

  function run(svg: string | null, ...args: string[]) {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'social-picture-')));
    made.push(dir);
    for (const file of [SCRIPT, SVG]) mkdirSync(dirname(join(dir, file)), { recursive: true });
    copyFileSync(join(root, SCRIPT), join(dir, SCRIPT));
    if (svg !== null) writeFileSync(join(dir, SVG), svg);
    const got = spawnSync('swift', ['-module-cache-path', cache, join(dir, SCRIPT), ...args], { cwd: tmpdir(), encoding: 'utf8' });
    return { ...got, png: join(dir, PNG) };
  }

  it('makes the PNG from the SVG beside it, whatever folder it is run from', () => {
    const got = run(readFileSync(join(root, SVG), 'utf8'));
    expect(got.status, got.stderr).toBe(0);
    expect(got.stdout).toContain('social.png: 1280 by 640');
    expectSocialPicture(readFileSync(got.png));
  });

  it('refuses an SVG of another size, and writes nothing', () => {
    const got = run('<svg xmlns="http://www.w3.org/2000/svg" width="640" height="640"><rect width="640" height="640"/></svg>');
    expect(got.stderr).toContain('1280 by 640');
    expect(got.status).toBe(1);
    expect(existsSync(got.png)).toBe(false);
  });

  it('refuses when the SVG is missing', () => {
    const got = run(null);
    expect(got.stderr).toContain('social.svg');
    expect(got.status).toBe(1);
  });

  it('refuses an argument, and writes nothing', () => {
    const got = run(readFileSync(join(root, SVG), 'utf8'), 'other.svg');
    expect(got.stderr).toContain('usage:');
    expect(got.status).toBe(2);
    expect(existsSync(got.png)).toBe(false);
  });
});
