// @vitest-environment happy-dom
import { load } from '../public/app/router.js';

describe('the visit write', () => {
  it('asks for referrerPolicy same-origin, with the init it had', async () => {
    const calls: [string, any][] = [];
    await load(async (url, init) => {
      calls.push([url, init]);
      return { ok: true, status: 200, json: async () => ({ display: null }) } as any;
    });
    const visit = calls.find((c) => c[0] === '/api/visit');
    expect(visit).toBeTruthy();
    expect(visit![1].method).toBe('POST');
    expect(visit![1].referrerPolicy).toBe('same-origin');
    expect(visit![1].credentials).toBe('same-origin');
    expect(visit![1].redirect).toBe('manual');
  });
});
