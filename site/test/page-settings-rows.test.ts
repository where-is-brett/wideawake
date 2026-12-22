// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';

describe('card.css draws the key row on two lines', () => {
  const css = readFileSync(process.cwd() + '/site/public/app/slots/card.css', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const bodies = (selector: string) =>
    [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter((m) => m[1]!.split(',').map((s) => s.trim()).includes(selector))
      .map((m) => m[2]!.replace(/\s+/g, ' '))
      .join(' ');
  it('each of the two spans is a block, the value wraps anywhere and stays selectable', () => {
    expect(bodies('.key-row .row-label')).toMatch(/display:\s*block/);
    expect(bodies('.key-row .row-value')).toMatch(/display:\s*block/);
    expect(bodies('.key-row .row-value')).toMatch(/overflow-wrap:\s*anywhere/);
    expect(bodies('.key-row')).toMatch(/user-select:\s*text/);
    expect(css).not.toMatch(/\.key-row[^{]*\{[^}]*#[0-9a-fA-F]{3,8}\b/);
  });
});
