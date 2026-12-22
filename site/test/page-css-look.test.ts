import { readFileSync } from 'node:fs';

const raw = readFileSync(process.cwd() + '/site/public/app.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

describe('app.css after the look at phone and desktop width', () => {
  it('centres the Not now mark in the sheet head, beside the lane capsule', () => {
    const m = /\.sheet-head \.held-tag\s*\{([^}]*)\}/.exec(raw);
    expect(m).not.toBeNull();
    expect(m![1]).toMatch(/align-self:\s*center/);
  });

  it('lets the composer sit inside the page column at desktop width, after the phone rule that fixes it', () => {
    const fixed = raw.search(/\n\.composer\s*\{[^}]*position:\s*fixed/);
    expect(fixed).toBeGreaterThan(-1);
    const desktop = /@media \(min-width: 1024px\)\s*\{\s*\.composer\s*\{[^}]*position:\s*static[^}]*\}\s*\}/.exec(raw);
    expect(desktop).not.toBeNull();
    expect(desktop!.index).toBeGreaterThan(fixed);
  });
});
