// @vitest-environment happy-dom
// With the page slots empty, loading the Settings screen loads neither answer.js nor view-switch.js.
const loaded = vi.hoisted(() => ({ answer: false, answers: false, switch: false }));
vi.mock('../public/app/slots/register.js', () => ({ slot: {} }));
vi.mock('../public/app/slots/card.js', () => ({ slot: {} }));
vi.mock('../public/app/slots/session.js', () => ({ slot: {} }));
vi.mock('../public/app/slots/hold.js', () => ({ slot: {} }));
vi.mock('../public/app/slots/answers.js', () => ({ slot: {} }));
vi.mock('../public/app/slots/switch.js', () => ({ slot: {} }));
// Each factory runs only if some module imports it.
vi.mock('../public/app/answer.js', () => {
  loaded.answer = true;
  return {};
});
vi.mock('../public/app/view-answers.js', () => {
  loaded.answers = true;
  return {};
});
vi.mock('../public/app/view-switch.js', () => {
  loaded.switch = true;
  return {};
});

describe('the Settings screen with every slot empty', () => {
  it('with every slot empty, loading view-settings.js loads neither answer.js nor view-switch.js', async () => {
    const settings = await import('../public/app/view-settings.js');
    expect(typeof settings.renderSettings).toBe('function');
    expect(loaded).toEqual({ answer: false, answers: false, switch: false });
  });
});
