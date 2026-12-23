import { createHash } from 'node:crypto';
import { rev } from './contract.js';
import { validateDisplay } from './display.ts';
import { exampleDisplayV2 } from './example-display-v2.ts';
import { prepareDisplayWrite } from './store-sql.ts';

const v2 = (): any => structuredClone(exampleDisplayV2);
const nodeSha = async (b: Uint8Array) => new Uint8Array(createHash('sha256').update(b).digest());
const line = (text: string) => ({ name: 'settles', text });

/** The example with settles lines at the end of v2-tap. */
function withSettles(...texts: string[]): any {
  const d = v2();
  d.items[1].fields.push(...texts.map(line));
  return d;
}

/** The rev of v2-tap as the validator hands it on, so a line it dropped or refused cannot pass. */
async function tapRev(d: any): Promise<string> {
  const r = validateDisplay(d);
  if (!r.ok) throw new Error(r.error);
  return rev(r.display.project.id, 'v2-tap', r.display.items[1]!.fields, nodeSha);
}

function refused(d: any, pathPart: string) {
  const r = validateDisplay(d);
  expect(r.ok).toBe(false);
  if (!r.ok) expect(r.error).toContain(pathPart);
}

// The hash this code gave before the field existed: a waiting answer signs it.
const TAP_REV = '758038558f531db1f5df3506123ec2101065e33e0c06bf4b1011f4036742f97c';

it('takes none, one and five; refuses six, an empty one, one before by, and one in format 1', () => {
  const five = ['One', 'Two', 'Three', 'Four', 'Five'];
  for (const texts of [[], five.slice(0, 1), five]) {
    const d = withSettles(...texts);
    const r = validateDisplay(d);
    expect(r.ok, `${texts.length} lines`).toBe(true);
    if (r.ok) expect(r.display).toEqual(d);
  }
  refused(withSettles(...five, 'Six'), 'items[1].fields');
  refused(withSettles(''), 'items[1].fields');
  refused(withSettles('   '), 'items[1].fields');
  const early = v2();
  early.items[1].fields.splice(-1, 0, line('One'));
  refused(early, 'items[1].fields');
  const old: any = v2();
  old.format = 1;
  old.built.commit = '0123456';
  for (const it of old.items) it.fields = it.fields.filter((x: any) => x.name !== 'by');
  expect(validateDisplay(old).ok).toBe(true);
  const n = old.items[1].fields.length;
  old.items[1].fields.push(line('One'));
  refused(old, `items[1].fields[${n}].name`);
});

it('an item without settles has the rev it had before', async () => {
  expect(await tapRev(v2())).toBe(TAP_REV);
});

it('a changed settles line changes the rev', async () => {
  const one = await tapRev(withSettles('The form asks for an email only.'));
  const other = await tapRev(withSettles('The form asks for a phone number.'));
  expect(one).not.toBe(TAP_REV);
  expect(other).not.toBe(one);
});

it('an address in a settles line is refused at the write', async () => {
  const d = withSettles('x@example.test');
  const r = await prepareDisplayWrite(JSON.stringify(d), '2026-12-02T09:00:01.000Z');
  expect(r.ok).toBe(false);
  if (!r.ok) {
    const path = `items[1].fields[${d.items[1].fields.length - 1}].text`;
    // No findings at all means it was refused for something else before the screen saw it.
    expect(r.findings ?? []).toContainEqual(expect.objectContaining({ path, rule: 'email' }));
  }
});
