// Test helper only: long texts made of what comes close to a telephone number of three, three and four digits and is
// none. Both screens are timed on them.

/** The piece again and again, `length` characters in all; what is left over is filled with a letter. */
const filled = (piece: string, length: number): string => piece.repeat(Math.floor(length / piece.length)).padEnd(length, 'x');

export const nearMisses = (length: number): [string, string][] =>
  [
    ['a letter before it', 'a202.555.0143 '],
    ['a letter behind a dot after it', '202.555.0143.a '],
    ['a digit too many', '202.555.01434x '],
    ['two signs that differ', '202.555/0143 '],
    ['a country code and two groups', '1.202.555.'],
    ['a plus and a code alone', '+1.'],
    ['one long path', '202/555/0143/'],
    ['digits and dots', '1.'],
  ].map(([name, piece]): [string, string] => [name!, filled(piece!, length)]);
