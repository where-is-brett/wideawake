// @vitest-environment happy-dom
// The site end of the shipped tea stand plan: through the harness world, read-only, and the page's own Home render.
import { readFileSync } from 'node:fs';
import { h } from '../public/app/h.js';
import { mapStatus, planFrom } from '../../examples/adapters/tea-stand/map.ts';
import type { PlanPart, StatusRecord } from '../../examples/adapters/tea-stand/map.ts';
import { renderHome } from '../public/app/view-home.js';
import { makeWorld } from './harness/world.ts';
import type { World } from './harness/world.ts';

const HOST = '127.0.0.1:8123';
const fixtureText = readFileSync(process.cwd() + '/examples/adapters/tea-stand/fixtures/status.json', 'utf8');
const built = { commit: '0123456789abcdef0123456789abcdef01234567', at: '2026-12-02T09:30:00Z' };

// The world is bound to one project id ('example-project'), so the tea stand's display is put under that id.
const teaDisplay = () => {
  const d = mapStatus(JSON.parse(fixtureText) as StatusRecord, built, 2);
  return { ...d, project: { ...d.project, id: 'example-project' } };
};
const expectedPlan = () => planFrom((JSON.parse(fixtureText) as StatusRecord).plan as PlanPart);

type StateBody = { me: unknown; chat: unknown; display: Record<string, unknown>; receivedAt: string; holds: string[]; previousVisit: string | null; chats: unknown };
async function putAndRead(world: World): Promise<StateBody> {
  const put = await world.macFetch('/mac/display', { method: 'PUT', body: JSON.stringify(teaDisplay()) });
  expect(put.status).toBe(204);
  const res = await world.handle(new Request(`${world.origin(HOST)}/api/state`));
  expect(res.status).toBe(200);
  return (await res.json()) as StateBody;
}

beforeEach(() => {
  document.body.replaceChildren(h('main', null));
});

describe('the shipped tea stand display at the site', () => {
  it('with PLAN on, the state display carries the plan of the fixture part', async () => {
    const world = await makeWorld({ answering: 'off' });
    world.env.PLAN = 'on';
    const state = await putAndRead(world);
    expect(state.display.plan).toEqual(expectedPlan());
  });

  it('with PLAN unset, the same put is stored and the state display has no plan key', async () => {
    const world = await makeWorld({ answering: 'off' });
    const state = await putAndRead(world);
    expect('plan' in state.display).toBe(false);
  });

  it('Home drawn from that state shows the Plan entry with 3 of 5', async () => {
    const world = await makeWorld({ answering: 'off' });
    world.env.PLAN = 'on';
    const state = await putAndRead(world);
    const home = renderHome(state as never, new Date(2026, 11, 3, 15, 0, 0));
    const entry = home.querySelector('a[href="#/plan"]');
    expect(entry).not.toBeNull();
    expect(entry!.textContent).toContain('3 of 5');
  });
});
