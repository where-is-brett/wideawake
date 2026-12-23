// The links from one page of this repository to another file of it.
import path from 'node:path';

export type Page = { path: string; text: string };
export type DeadLink = { path: string; line: number };

// `[words](target)`, `![words](target "title")` and `[name]: target`.
const LINK = /\]\(\s*(?:<([^>\n]*)>|([^)\s]+))|^ {0,3}\[[^\]\n]+\]:[ \t]*(?:<([^>\n]*)>|(\S+))/gm;
// An example of a page is no link of this one: the lines of a fenced block, and what stands between backticks.
const CODE = /^( {0,3})(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^ {0,3}\2[`~]*[ \t]*$|$(?![\s\S]))|(`+)(?!`)[^\n]*?[^`\n]\3(?!`)/gm;

const blank = (text: string): string => text.replace(/[^\n]/g, ' ');

// The links of the pages that lead to no file and no folder among `all`. A link with a scheme, or to a place
// on the page itself, is not looked at; one that begins with a slash leads nowhere in a repository.
export function deadLinks(pages: Page[], all: Iterable<string>): DeadLink[] {
  const there = new Set<string>();
  for (const file of all) {
    for (let at = file; at !== '.' && !there.has(at); at = path.posix.dirname(at)) there.add(at);
  }
  return pages.flatMap((page) =>
    Array.from(page.text.replace(CODE, blank).matchAll(LINK)).flatMap((m) => {
      const target = (m[1] ?? m[2] ?? m[3] ?? m[4]).replace(/[?#].*$/, '');
      if (target === '' || /^[a-z][a-z0-9+.-]*:/i.test(target)) return [];
      let name = target;
      try {
        name = decodeURIComponent(target);
      } catch {
        // Not an escaped name: taken as it stands.
      }
      const leads = path.posix.join(path.posix.dirname(page.path), name).replace(/\/$/, '');
      if (!name.startsWith('/') && (leads === '.' || there.has(leads))) return [];
      return [{ path: page.path, line: page.text.slice(0, m.index).split('\n').length }];
    }),
  );
}
