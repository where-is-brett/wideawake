// The Home Screen app gets its id and its title; nothing else is added to the install.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const html = readFileSync('site/public/index.html', 'utf8');

describe('the Home Screen app\'s id and title', () => {
  it('the manifest parses and has "id": "/"', () => {
    const manifest = JSON.parse(readFileSync('site/public/manifest.webmanifest', 'utf8'));
    expect(manifest.id).toBe('/');
  });

  it('index.html has the title meta right after the status-bar-style meta', () => {
    expect(html).toContain(
      '<meta name="apple-mobile-web-app-status-bar-style" content="default">\n<meta name="apple-mobile-web-app-title" content="Dashboard">',
    );
  });

  it('index.html has one color-scheme meta, "light dark", and no startup image link', () => {
    expect(html.match(/<meta[^>]*name="color-scheme"[^>]*>/g)).toEqual(['<meta name="color-scheme" content="light dark">']);
    expect(html).not.toContain('apple-touch-startup-image');
  });
});
