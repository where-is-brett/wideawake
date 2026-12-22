// @vitest-environment happy-dom
const loaded = vi.hoisted(() => ({ load: vi.fn(async () => undefined) }));
vi.mock('../public/app/router.js', () => ({ load: loaded.load }));

describe('main.js touch line', () => {
  it('adds one passive touchstart listener on the document, and it does nothing', async () => {
    const add = vi.spyOn(document, 'addEventListener');
    await import('../public/app/main.js');
    const touch = add.mock.calls.filter((c) => c[0] === 'touchstart');
    expect(touch).toHaveLength(1);
    const [type, fn, options] = touch[0]!;
    expect(type).toBe('touchstart');
    expect(typeof fn).toBe('function');
    expect(typeof options).toBe('object');
    expect((options as AddEventListenerOptions).passive).toBe(true);

    const event = new Event('touchstart', { cancelable: true, bubbles: true });
    document.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect((fn as (e: Event) => unknown)(event)).toBeUndefined();
    expect(event.defaultPrevented).toBe(false);
  });
});
