// @vitest-environment happy-dom
import { madeUpKey } from '../../format/test-p256.ts';
import { click, fakeCredentials } from './fake-authenticator.ts';

test('a click bubbles, so a page that listens on an ancestor sees it, and a call made there is sync', async () => {
  const key = await madeUpKey();
  const fake = fakeCredentials({ hostname: 'dash.example.test', origin: 'https://dash.example.test', key });
  const parent = document.createElement('div');
  const button = document.createElement('button');
  parent.appendChild(button);
  const pending: Promise<unknown>[] = [];
  parent.addEventListener('click', () => {
    pending.push(fake.get({ publicKey: { challenge: new Uint8Array(32) } }));
  });
  click(button, () => {});
  await Promise.all(pending);
  expect(pending).toHaveLength(1);
  expect(fake.calls.map((x) => x.sync)).toEqual([true]);
});
