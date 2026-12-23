// What the assets are asked for under the setting `LOOK`: while it is exactly `on`, the look's start pages stand in for
// today's two. The look's pages are served under those two addresses only, never under their own.

export type Assets = { fetch(req: Request): Promise<Response> };

const SWAPPED: ReadonlyMap<string, string> = new Map([
  ['/', '/look/'],
  ['/list/', '/look/list/'],
]);

/** `assets` is read only when a request comes: a Worker may be built without any. */
export function lookAssets(assets: Assets, env: Record<string, unknown>): Assets {
  return {
    async fetch(req: Request): Promise<Response> {
      const url = new URL(req.url);
      let path: string;
      try {
        path = decodeURIComponent(url.pathname);
      } catch {
        return assets.fetch(req);
      }
      const single = path.replace(/\/{2,}/g, '/');
      // The host would answer `/look.html` with a redirect to `/look/`, and so tell of a page that is never served there.
      if (single === '/look' || single === '/look.html' || single.startsWith('/look/')) {
        return new Response(JSON.stringify({ error: 'Not found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
      }
      const served = env.LOOK === 'on' ? SWAPPED.get(path) : undefined;
      if (served === undefined) return assets.fetch(req);
      return assets.fetch(new Request(new URL(served, url), { method: 'GET', headers: req.headers }));
    },
  };
}
