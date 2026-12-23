const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

export function withHeaders(res: Response): Response {
  // An open line's answer carries the socket, which a copy would drop.
  if (res.status === 101) return res;
  const out = new Response(res.body, res);
  out.headers.set('Cache-Control', 'no-store, private');
  out.headers.set('X-Robots-Tag', 'noindex, nofollow');
  out.headers.set('Content-Security-Policy', CSP);
  out.headers.set('X-Content-Type-Options', 'nosniff');
  out.headers.set('Referrer-Policy', 'no-referrer');
  return out;
}

export function notSetUp(): Response {
  return withHeaders(
    new Response('Not set up.', {
      status: 503,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    }),
  );
}
