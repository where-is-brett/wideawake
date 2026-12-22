import { validateDisplay } from './display.ts';
import { exampleDisplayV2 } from './example-display-v2.ts';
import { screenDisplay } from './screen.ts';
import { prepareDisplayWrite } from './store-sql.ts';

// A display holding the chain b#t1 -> item b#t2, as in display-replace.test.ts.
function chain(text: string): any {
  const d: any = structuredClone(exampleDisplayV2);
  d.items[0].id = 'b#t2';
  d.items[0].replaces = 'b#t1';
  d.reworked = [{ id: 'b#t1', group: null, text, day: '2026-12-15', replaces: null, replacedBy: 'b#t2' }];
  return d;
}
const checked = (text: string) => {
  const r = validateDisplay(chain(text));
  if (!r.ok) throw new Error(r.error);
  return r.display;
};

describe('the screen reads reworked texts', () => {
  it('finds an email address in a reworked text', () => {
    expect(screenDisplay(checked('write to someone@example.test'))).toEqual([{ path: 'reworked[0].text', rule: 'email' }]);
  });

  it('finds a phone number in a reworked text', () => {
    expect(screenDisplay(checked('call 202 555 0143'))).toEqual([{ path: 'reworked[0].text', rule: 'phone' }]);
  });

  it('finds nothing in a plain reworked text', () => {
    expect(screenDisplay(checked('Q?'))).toEqual([]);
  });

  it('is refused by prepareDisplayWrite when a reworked text holds an email address', async () => {
    const r = await prepareDisplayWrite(JSON.stringify(chain('write to someone@example.test')), '2026-12-21T10:00:00Z');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.status).toBe(422);
      expect(r.error).toBe('display holds an email address or phone number');
      expect(r.findings).toEqual([{ path: 'reworked[0].text', rule: 'email' }]);
    }
  });
});
