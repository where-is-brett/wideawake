import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadLists } from './export-lists.ts';
import type { Lists } from './export-lists.ts';
import { scanFile } from './export-scan.ts';
import type { Finding } from './export-scan.ts';

const base = {
  allow: ['docs/'],
  private: ['secret/'],
  words: ['quillbrook'],
  oldNames: ['oldnest'],
  hosts: ['ledger.quillbrook.example'],
  ids: ['0f1e2d3c-4b5a-4968-8776-655443322110'],
  labels: ['com.oldnest.courier'],
  zones: 'none',
};

function scratch(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'export-files-'));
}

function make(over: Record<string, unknown> = {}): Lists {
  const file = path.join(scratch(), 'lists.json');
  fs.writeFileSync(file, JSON.stringify({ ...base, ...over }));
  return loadLists(file, scratch());
}

const enc = (s: string) => new TextEncoder().encode(s);
const cat = (...parts: number[][]) => new Uint8Array(parts.flat());

function be32(n: number): number[] {
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
}

function pngChunk(type: string, data: number[]): number[] {
  return [...be32(data.length), ...Array.from(enc(type)), ...data, 0, 0, 0, 0];
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function png(...chunks: Array<[string, number[]]>): Uint8Array {
  return cat(PNG_SIG, ...chunks.map(([t, d]) => pngChunk(t, d)));
}

const IHDR: [string, number[]] = ['IHDR', [0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0]];
const IDAT: [string, number[]] = ['IDAT', [0x78, 0x9c, 0x63, 0, 0, 0, 2, 0, 1]];
const IEND: [string, number[]] = ['IEND', []];

function seg(marker: number, data: number[]): number[] {
  const len = data.length + 2;
  return [0xff, marker, (len >>> 8) & 255, len & 255, ...data];
}

const JFIF = [0x4a, 0x46, 0x49, 0x46, 0];
const SOF = seg(0xc0, [8, 0, 1, 0, 1, 1, 1, 0x11, 0]);
const SOS = seg(0xda, [1, 1, 0, 0, 63, 0]);

function jpeg(...segments: number[][]): Uint8Array {
  return cat([0xff, 0xd8], ...segments, SOF, SOS, [1, 2, 3], [0xff, 0xd9]);
}

// A JFIF segment of exactly 16 bytes of length, with no thumbnail.
const APP0 = seg(0xe0, [...JFIF, 1, 1, 0, 0, 1, 0, 1, 0, 0]);

const kindsOf = (fs_: Finding[]) => fs_.map((f) => f.kind);

test('a path holding a private word is found at line 0', () => {
  const lists = make();
  const found = scanFile('docs/quillbrook-notes.md', enc('plain text\n'), '100644', lists);
  expect(found).toEqual([{ path: 'docs/quillbrook-notes.md', line: 0, kind: 'private-word' }]);
});

test('path and file findings come in one list sorted by line, then kind', () => {
  const lists = make();
  const found = scanFile('docs/oldnest.bin', cat([0xff, 0xfe, 0, 1]), '100644', lists);
  expect(found).toEqual([
    { path: 'docs/oldnest.bin', line: 0, kind: 'binary' },
    { path: 'docs/oldnest.bin', line: 0, kind: 'old-name' },
  ]);
});

test('a kind found in both the path and the file is reported once at line 0', () => {
  const zeroWidth = String.fromCharCode(0x200b);
  const found = scanFile(`docs/a${zeroWidth}b.bin`, cat([0xc3, 0x28]), '100644', make());
  expect(kindsOf(found)).toEqual(['binary', 'invisible']);
  expect(found.every((f) => f.line === 0)).toBe(true);
});

test('a path is always scanned in full: vectors exempt the content, not the path', () => {
  const lists = make({ vectors: ['vec/'] });
  const found = scanFile('vec/ana@quillbrook.net.txt', enc('plain\n'), '100644', lists);
  expect(found).toEqual([
    { path: 'vec/ana@quillbrook.net.txt', line: 0, kind: 'email' },
    { path: 'vec/ana@quillbrook.net.txt', line: 0, kind: 'private-word' },
  ]);
});

test('a tab, CR or LF in a path is invisible at line 0', () => {
  for (const name of ['docs/a\tb.md', 'docs/a\rb.md', 'docs/a\nb.md']) {
    expect(scanFile(name, enc('ok\n'), '100644', make())).toEqual([{ path: name, line: 0, kind: 'invisible' }]);
  }
});

test('a PDF is binary even when it decodes as UTF-8', () => {
  expect(scanFile('docs/a.pdf', enc('%PDF-1.4\n%%EOF\n'), '100644', make())).toEqual([
    { path: 'docs/a.pdf', line: 0, kind: 'binary' },
  ]);
});

test('images entries ending in a slash match as folder prefixes', () => {
  const lists = make({ images: ['img/'] });
  expect(scanFile('img/a.png', png(IHDR, IDAT, IEND), '100644', lists)).toEqual([]);
});

test('a clean path and clean text give no findings', () => {
  expect(scanFile('docs/a.md', enc('hello\n'), '100644', make())).toEqual([]);
});

test('the file text is scanned with line numbers', () => {
  const found = scanFile('docs/a.md', enc('ok\nthe quillbrook line\n'), '100644', make());
  expect(found).toEqual([{ path: 'docs/a.md', line: 2, kind: 'private-word' }]);
});

test('the author email option reaches the text scan', () => {
  const plain = scanFile('docs/a.md', enc('mail ana@quillbrook.net\n'), '100644', make());
  const own = scanFile('docs/a.md', enc('mail ana@quillbrook.net\n'), '100644', make(), {
    authorEmail: 'ana@quillbrook.net',
  });
  expect(kindsOf(plain)).toEqual(['email', 'private-word']);
  expect(kindsOf(own)).toEqual(['private-word']);
});

test('a symlink and a submodule entry are link findings', () => {
  const lists = make();
  expect(scanFile('docs/l', enc('../elsewhere'), '120000', lists)).toEqual([
    { path: 'docs/l', line: 0, kind: 'link' },
  ]);
  expect(scanFile('docs/sub', enc(''), '160000', lists)).toEqual([
    { path: 'docs/sub', line: 0, kind: 'link' },
  ]);
});

test('the bytes of a link are not read', () => {
  const found = scanFile('docs/l', enc('quillbrook'), '120000', make());
  expect(kindsOf(found)).toEqual(['link']);
});

test('a link whose path holds a private word gives both findings', () => {
  const found = scanFile('docs/quillbrook-link', enc('x'), '120000', make());
  expect(kindsOf(found).sort()).toEqual(['link', 'private-word']);
});

test('a non-UTF-8 file and a file with NUL are binary unless listed', () => {
  const lists = make({ images: ['docs/pic.dat'] });
  expect(scanFile('docs/a.bin', cat([0xc3, 0x28]), '100644', lists)).toEqual([
    { path: 'docs/a.bin', line: 0, kind: 'binary' },
  ]);
  expect(scanFile('docs/b.bin', cat([0x61, 0, 0x62]), '100644', lists)).toEqual([
    { path: 'docs/b.bin', line: 0, kind: 'binary' },
  ]);
  expect(scanFile('docs/pic.dat', png(IHDR, IDAT, IEND), '100644', lists)).toEqual([]);
});

test('an empty file is clean text', () => {
  expect(scanFile('docs/empty.md', new Uint8Array(0), '100644', make())).toEqual([]);
});

test('a listed PNG with only IHDR, IDAT and IEND is clean; with a tEXt chunk it is image-metadata', () => {
  const lists = make({ images: ['docs/a.png', 'docs/b.png'] });
  expect(scanFile('docs/a.png', png(IHDR, IDAT, IEND), '100644', lists)).toEqual([]);
  const text: [string, number[]] = ['tEXt', Array.from(enc('Comment\0hello'))];
  expect(scanFile('docs/b.png', png(IHDR, text, IDAT, IEND), '100644', lists)).toEqual([
    { path: 'docs/b.png', line: 0, kind: 'image-metadata' },
  ]);
});

test('every PNG metadata chunk type is image-metadata', () => {
  const lists = make({ images: ['docs/m.png'] });
  for (const type of ['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME']) {
    const chunk: [string, number[]] = [type, [1, 2, 3, 4]];
    expect(kindsOf(scanFile('docs/m.png', png(IHDR, chunk, IDAT, IEND), '100644', lists))).toEqual([
      'image-metadata',
    ]);
  }
});

test('bytes after IEND are image-metadata', () => {
  const lists = make({ images: ['docs/a.png'] });
  const tail: [string, number[]] = ['tEXt', [1, 2]];
  expect(kindsOf(scanFile('docs/a.png', png(IHDR, IDAT, IEND, tail), '100644', lists))).toEqual([
    'image-metadata',
  ]);
  const stray = cat(Array.from(png(IHDR, IDAT, IEND)), [0]);
  expect(kindsOf(scanFile('docs/a.png', stray, '100644', lists))).toEqual(['image-metadata']);
});

test('a PNG with an iCCP chunk or a private chunk is image-metadata', () => {
  const lists = make({ images: ['docs/a.png'] });
  for (const type of ['iCCP', 'prIV', 'caBX']) {
    const chunk: [string, number[]] = [type, [1, 2, 3, 4]];
    expect(kindsOf(scanFile('docs/a.png', png(IHDR, chunk, IDAT, IEND), '100644', lists))).toEqual([
      'image-metadata',
    ]);
  }
});

test('a PNG with the allowed ancillary chunks is clean', () => {
  const lists = make({ images: ['docs/a.png'] });
  const sizes: Record<string, number> = {
    PLTE: 3,
    tRNS: 3,
    gAMA: 4,
    cHRM: 32,
    sRGB: 1,
    pHYs: 9,
    sBIT: 3,
    bKGD: 6,
  };
  const more: Array<[string, number[]]> = Object.entries(sizes).map(([t, n]) => [t, new Array<number>(n).fill(1)]);
  expect(scanFile('docs/a.png', png(IHDR, ...more, IDAT, IEND), '100644', lists)).toEqual([]);
});

test('an allowed PNG chunk of the wrong size is image-metadata', () => {
  const lists = make({ images: ['docs/a.png'] });
  const bad: Array<[string, number[]]> = [
    ['gAMA', new Array<number>(29).fill(1)],
    ['cHRM', [1, 2, 3, 4]],
    ['sRGB', [0, 0]],
    ['pHYs', [1]],
    ['PLTE', [1, 2, 3, 4]],
    ['PLTE', []],
    ['sBIT', new Array<number>(5).fill(1)],
    ['bKGD', new Array<number>(7).fill(1)],
    ['tRNS', []],
  ];
  for (const chunk of bad) {
    expect(kindsOf(scanFile('docs/a.png', png(IHDR, chunk, IDAT, IEND), '100644', lists))).toEqual([
      'image-metadata',
    ]);
  }
  const shortHeader: [string, number[]] = ['IHDR', [0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0, 7]];
  expect(kindsOf(scanFile('docs/a.png', png(shortHeader, IDAT, IEND), '100644', lists))).toEqual([
    'image-metadata',
  ]);
  const longEnd: [string, number[]] = ['IEND', [1]];
  expect(kindsOf(scanFile('docs/a.png', png(IHDR, IDAT, longEnd), '100644', lists))).toEqual([
    'image-metadata',
  ]);
});

test('a truncated PNG chunk is image-metadata', () => {
  const lists = make({ images: ['docs/a.png'] });
  const whole = png(IHDR, IDAT, IEND);
  const cut = whole.slice(0, 8 + 25 + 6);
  expect(kindsOf(scanFile('docs/a.png', cut, '100644', lists))).toEqual(['image-metadata']);
  const noEnd = cat(PNG_SIG, be32(500), Array.from(enc('IDAT')), [1, 2, 3]);
  expect(kindsOf(scanFile('docs/a.png', noEnd, '100644', lists))).toEqual(['image-metadata']);
});

test('a listed JPEG with APP0 only is clean; with APP1 it is image-metadata', () => {
  const lists = make({ images: ['docs/a.jpg', 'docs/b.jpg'] });
  expect(scanFile('docs/a.jpg', jpeg(APP0), '100644', lists)).toEqual([]);
  expect(scanFile('docs/b.jpg', jpeg(APP0, seg(0xe1, [0x45, 0x78, 0x69, 0x66, 0])), '100644', lists)).toEqual([
    { path: 'docs/b.jpg', line: 0, kind: 'image-metadata' },
  ]);
});

test('JPEG APP13 and COM segments are image-metadata', () => {
  const lists = make({ images: ['docs/a.jpg'] });
  expect(kindsOf(scanFile('docs/a.jpg', jpeg(APP0, seg(0xed, [1, 2])), '100644', lists))).toEqual([
    'image-metadata',
  ]);
  expect(kindsOf(scanFile('docs/a.jpg', jpeg(APP0, seg(0xfe, [0x68, 0x69])), '100644', lists))).toEqual([
    'image-metadata',
  ]);
});

test('segments between scans are read', () => {
  const lists = make({ images: ['docs/a.jpg'] });
  const sos = seg(0xda, [1, 1, 0, 0, 63, 0]);
  const bytes = cat([0xff, 0xd8], APP0, SOF, sos, [1, 2], seg(0xe1, [1, 2]), sos, [3], [0xff, 0xd9]);
  expect(kindsOf(scanFile('docs/a.jpg', bytes, '100644', lists))).toEqual(['image-metadata']);
});

const sosSeg = SOS;

function progressive(...between: number[][]): Uint8Array {
  return cat(
    [0xff, 0xd8],
    APP0,
    seg(0xdb, [0, 1, 2]),
    seg(0xc2, [8, 0, 1, 0, 1, 1, 1, 0x11, 0]),
    seg(0xc4, [0, 1]),
    sosSeg,
    [1, 0xff, 0, 2, 0xff, 0xd3, 4],
    ...between,
    seg(0xc4, [0, 1]),
    sosSeg,
    [3],
    [0xff, 0xd9],
  );
}

test('a clean progressive JPEG with two scans is clean', () => {
  const lists = make({ images: ['docs/a.jpg'] });
  expect(scanFile('docs/a.jpg', progressive(), '100644', lists)).toEqual([]);
});

test('JPEG APP2, APP11 and COM between scans are image-metadata', () => {
  const lists = make({ images: ['docs/a.jpg'] });
  for (const marker of [0xe2, 0xeb, 0xfe]) {
    const bytes = progressive(seg(marker, [1, 2]));
    expect(kindsOf(scanFile('docs/a.jpg', bytes, '100644', lists))).toEqual(['image-metadata']);
  }
});

test('a byte after the JPEG end marker is image-metadata', () => {
  const lists = make({ images: ['docs/a.jpg'] });
  const bytes = cat(Array.from(progressive()), [0]);
  expect(kindsOf(scanFile('docs/a.jpg', bytes, '100644', lists))).toEqual(['image-metadata']);
});

test('a JPEG start of scan followed by text is image-metadata', () => {
  const lists = make({ images: ['docs/a.jpg'] });
  const bytes = cat([0xff, 0xd8, 0xff, 0xda], Array.from(enc('hello world')));
  expect(kindsOf(scanFile('docs/a.jpg', bytes, '100644', lists))).toEqual(['image-metadata']);
});

test('a JPEG with no end marker is image-metadata', () => {
  const lists = make({ images: ['docs/a.jpg'] });
  const whole = Array.from(progressive());
  expect(kindsOf(scanFile('docs/a.jpg', cat(whole.slice(0, -2)), '100644', lists))).toEqual([
    'image-metadata',
  ]);
});

test('an unreadable JPEG before the scan is image-metadata', () => {
  const lists = make({ images: ['docs/a.jpg'] });
  const cutLength = cat([0xff, 0xd8], [0xff, 0xe0, 0x00]);
  const tooLong = cat([0xff, 0xd8], [0xff, 0xe0, 0x01, 0x00, 1, 2, 3]);
  const noMarker = cat([0xff, 0xd8], [0x12, 0x34, 0x56]);
  for (const bytes of [cutLength, tooLong, noMarker]) {
    expect(kindsOf(scanFile('docs/a.jpg', bytes, '100644', lists))).toEqual(['image-metadata']);
  }
});

test('a JPEG that ends without a start of scan is image-metadata', () => {
  const lists = make({ images: ['docs/a.jpg'] });
  expect(kindsOf(scanFile('docs/a.jpg', cat([0xff, 0xd8], APP0), '100644', lists))).toEqual([
    'image-metadata',
  ]);
});

test('a listed GIF with a comment extension is image-metadata', () => {
  const lists = make({ images: ['docs/a.gif', 'docs/b.gif'] });
  const head = Array.from(enc('GIF89a'));
  const clean = cat(head, [1, 0, 1, 0, 0, 0, 0], [0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0], [0x3b]);
  const commented = cat(head, [1, 0, 1, 0, 0, 0, 0], [0x21, 0xfe, 2, 0x68, 0x69, 0], [0x3b]);
  expect(scanFile('docs/a.gif', clean, '100644', lists)).toEqual([]);
  expect(scanFile('docs/b.gif', commented, '100644', lists)).toEqual([
    { path: 'docs/b.gif', line: 0, kind: 'image-metadata' },
  ]);
});

const gifHead = [...Array.from(enc('GIF89a')), 1, 0, 1, 0, 0, 0, 0];
const gifImage = [0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0];
const gifControl = [0x21, 0xf9, 4, 0, 0, 0, 0, 0];
const gifLoop = [0x21, 0xff, 11, ...Array.from(enc('NETSCAPE2.0')), 3, 1, 0, 0, 0];

test('a clean animated GIF with a graphic control and NETSCAPE2.0 is clean', () => {
  const lists = make({ images: ['docs/a.gif'] });
  const bytes = cat(gifHead, gifLoop, gifControl, gifImage, gifControl, gifImage, [0x3b]);
  expect(scanFile('docs/a.gif', bytes, '100644', lists)).toEqual([]);
});

test('GIF plain-text and XMP extensions are image-metadata', () => {
  const lists = make({ images: ['docs/a.gif'] });
  const plainText = [0x21, 0x01, 12, 0, 0, 0, 0, 1, 0, 1, 0, 1, 1, 0, 0, 2, 0x68, 0x69, 0];
  const xmp = [0x21, 0xff, 11, ...Array.from(enc('XMP DataXMP')), 2, 0x68, 0x69, 0];
  for (const block of [plainText, xmp]) {
    const bytes = cat(gifHead, block, gifImage, [0x3b]);
    expect(kindsOf(scanFile('docs/a.gif', bytes, '100644', lists))).toEqual(['image-metadata']);
  }
});

test('a byte after the GIF end byte (3B) is image-metadata', () => {
  const lists = make({ images: ['docs/a.gif'] });
  const bytes = cat(gifHead, gifImage, [0x3b, 0]);
  expect(kindsOf(scanFile('docs/a.gif', bytes, '100644', lists))).toEqual(['image-metadata']);
});

test('a GIF with no end byte (3B) is image-metadata', () => {
  const lists = make({ images: ['docs/a.gif'] });
  expect(kindsOf(scanFile('docs/a.gif', cat(gifHead, gifImage), '100644', lists))).toEqual(['image-metadata']);
});

test('a listed SVG with metadata is image-metadata alongside its text findings', () => {
  const lists = make({ images: ['docs/a.svg'] });
  const clean = scanFile('docs/a.svg', enc('<svg><metadata>x</metadata></svg>\n'), '100644', lists);
  expect(clean).toEqual([{ path: 'docs/a.svg', line: 0, kind: 'image-metadata' }]);
  const both = scanFile('docs/a.svg', enc('<svg>\n<metadata>quillbrook</metadata></svg>\n'), '100644', lists);
  expect(both).toEqual([
    { path: 'docs/a.svg', line: 0, kind: 'image-metadata' },
    { path: 'docs/a.svg', line: 2, kind: 'private-word' },
  ]);
  for (const text of ['<svg sodipodi:version="1"/>', '<svg inkscape:version="1"/>']) {
    expect(kindsOf(scanFile('docs/a.svg', enc(text), '100644', lists))).toEqual(['image-metadata']);
  }
});

test('the image format is decided by the magic bytes, not the extension', () => {
  const lists = make({ images: ['docs/looks-like.jpg'] });
  const tx: [string, number[]] = ['tEXt', [1, 2]];
  expect(kindsOf(scanFile('docs/looks-like.jpg', png(IHDR, tx, IEND), '100644', lists))).toEqual([
    'image-metadata',
  ]);
});

test('any other listed image format is binary', () => {
  const lists = make({ images: ['docs/a.webp'] });
  const riff = cat(Array.from(enc('RIFF')), [4, 0, 0, 0], Array.from(enc('WEBP')), [0xff, 0x80]);
  expect(scanFile('docs/a.webp', riff, '100644', lists)).toEqual([
    { path: 'docs/a.webp', line: 0, kind: 'binary' },
  ]);
});

test('an unlisted PNG is binary and is not read for metadata', () => {
  const lists = make();
  expect(scanFile('docs/a.png', png(IHDR, IDAT, IEND), '100644', lists)).toEqual([
    { path: 'docs/a.png', line: 0, kind: 'binary' },
  ]);
});

test('a listed SVG is scanned as text', () => {
  const lists = make({ images: ['docs/a.svg'] });
  expect(scanFile('docs/a.svg', enc('<svg><title>ok</title></svg>\n'), '100644', lists)).toEqual([]);
  expect(scanFile('docs/a.svg', enc('<svg>\n<title>quillbrook</title></svg>\n'), '100644', lists)).toEqual([
    { path: 'docs/a.svg', line: 2, kind: 'private-word' },
  ]);
});

test('a byte order mark is decoded and reaches the invisible rule', () => {
  const bytes = cat([0xef, 0xbb, 0xbf], Array.from(enc('hello\n')));
  expect(kindsOf(scanFile('docs/a.md', bytes, '100644', make()))).toContain('invisible');
});

test('vectors exempt the shape kinds of a path, not the file kinds', () => {
  const lists = make({ vectors: ['docs/v.md'] });
  expect(scanFile('docs/v.md', enc('ana@quillbrook.net\n'), '100644', lists)).toEqual([
    { path: 'docs/v.md', line: 1, kind: 'private-word' },
  ]);
  expect(kindsOf(scanFile('docs/v.md', cat([0xc3, 0x28]), '100644', lists))).toEqual(['binary']);
});

test('the SVG check runs on any SVG text file, listed or not', () => {
  const lists = make({ images: ['docs/listed.svg'] });
  const cases: Array<[string, string]> = [
    ['docs/logo.svg', '<svg><metadata></metadata></svg>'],
    ['docs/LOGO.SVG', '<svg><metadata></metadata></svg>'],
    ['docs/listed.svg', '<svg:metadata>x</svg:metadata>'],
    ['docs/a.html', '<svg><rdf:RDF></rdf:RDF></svg>'],
    ['docs/b.html', '<SVG><cc:Work></cc:Work><x:METADATA/></SVG>'],
  ];
  for (const [file, text] of cases) {
    expect(kindsOf(scanFile(file, enc(text), '100644', lists))).toEqual(['image-metadata']);
  }
  expect(scanFile('docs/plain.svg', enc('<svg><title>ok</title></svg>'), '100644', lists)).toEqual([]);
  expect(scanFile('docs/notes.md', enc('about metadata here'), '100644', lists)).toEqual([]);
});

test('an allowed JPEG segment of the wrong size is image-metadata', () => {
  const lists = make({ images: ['docs/a.jpg'] });
  const textAfter = seg(0xe0, [...JFIF, ...Array.from(enc('hello wor'))]);
  const shortJfif = seg(0xe0, [...JFIF, 0x68, 0x69]);
  const thumb = seg(0xe0, [...JFIF, 1, 1, 0, 0, 1, 0, 1, 1, 1]);
  const adobe = seg(0xee, [...Array.from(enc('Adobe')), 0, 100, 0, 0, 0, 0, 1]);
  const badAdobe = seg(0xee, [...Array.from(enc('Adobe')), 0, 100]);
  const notAdobe = seg(0xee, Array.from(enc('Photoshop 3.0')).slice(0, 12));
  expect(scanFile('docs/a.jpg', jpeg(adobe), '100644', lists)).toEqual([]);
  for (const bad of [textAfter, shortJfif, thumb, badAdobe, notAdobe]) {
    expect(kindsOf(scanFile('docs/a.jpg', jpeg(bad), '100644', lists))).toEqual(['image-metadata']);
  }
});

test('a JPEG that reaches the end marker before any scan is image-metadata', () => {
  const lists = make({ images: ['docs/a.jpg'] });
  const bytes = cat([0xff, 0xd8], APP0, [0xff, 0xd9]);
  expect(kindsOf(scanFile('docs/a.jpg', bytes, '100644', lists))).toEqual(['image-metadata']);
});

test('a JPEG scan needs a frame first and an exact length', () => {
  const lists = make({ images: ['docs/a.jpg'] });
  const noFrame = cat([0xff, 0xd8, 0xff, 0xda, 0x00, 0x02], Array.from(enc('hello world')), [0xff, 0xd9]);
  expect(kindsOf(scanFile('docs/a.jpg', noFrame, '100644', lists))).toEqual(['image-metadata']);
  const noFrameValidScan = cat([0xff, 0xd8], APP0, SOS, [1, 2], [0xff, 0xd9]);
  expect(kindsOf(scanFile('docs/a.jpg', noFrameValidScan, '100644', lists))).toEqual(['image-metadata']);
  const wrong = cat([0xff, 0xd8], APP0, SOF, seg(0xda, [1, 1, 0, 0, 63, 0, 0]), [1, 2], [0xff, 0xd9]);
  expect(kindsOf(scanFile('docs/a.jpg', wrong, '100644', lists))).toEqual(['image-metadata']);
  const shortScan = cat([0xff, 0xd8], APP0, SOF, seg(0xda, [1, 1, 0]), [1, 2], [0xff, 0xd9]);
  expect(kindsOf(scanFile('docs/a.jpg', shortScan, '100644', lists))).toEqual(['image-metadata']);
});

test('GIF extensions are held to their fixed sizes', () => {
  const lists = make({ images: ['docs/a.gif'] });
  const extraControl = [0x21, 0xf9, 4, 0, 0, 0, 0, 1, 0xaa, 0];
  const extraLoop = [0x21, 0xff, 11, ...Array.from(enc('NETSCAPE2.0')), 3, 1, 0, 0, 1, 0xaa, 0];
  const shortControl = [0x21, 0xf9, 3, 0, 0, 0, 0];
  const shortLoop = [0x21, 0xff, 11, ...Array.from(enc('NETSCAPE2.0')), 2, 1, 0, 0];
  for (const block of [extraControl, extraLoop, shortControl, shortLoop]) {
    const bytes = cat(gifHead, block, gifImage, [0x3b]);
    expect(kindsOf(scanFile('docs/a.gif', bytes, '100644', lists))).toEqual(['image-metadata']);
  }
});

test('vectors skip the SVG text rule, not the binary image readers', () => {
  const lists = make({ vectors: ['vec/'], images: ['vec/a.png'] });
  const svg = enc('<svg><metadata></metadata></svg>');
  expect(scanFile('vec/a.ts', svg, '100644', lists)).toEqual([]);
  expect(kindsOf(scanFile('docs/a.ts', svg, '100644', lists))).toEqual(['image-metadata']);
  const text: [string, number[]] = ['tEXt', [1, 2]];
  expect(kindsOf(scanFile('vec/a.png', png(IHDR, text, IDAT, IEND), '100644', lists))).toEqual([
    'image-metadata',
  ]);
});

test('a PDF header in the first 1024 bytes makes the file binary', () => {
  const lists = make();
  const lead = enc('junk\n%PDF-1.4\nsome text\n');
  expect(scanFile('docs/a.txt', lead, '100644', lists)).toEqual([{ path: 'docs/a.txt', line: 0, kind: 'binary' }]);
  const late = enc(`${'x'.repeat(1100)}\n%PDF-1.4\n`);
  expect(scanFile('docs/b.txt', late, '100644', lists)).toEqual([]);
});
