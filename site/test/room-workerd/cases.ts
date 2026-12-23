// The cases the test Worker runs on the host's runtime, by name, so that the test can report each.
export const CASES = [
  'a phone and a Mac open: a socket each, and the protocol named to the phone alone',
  'words reach the phone, typing reaches the Mac, and what the site tells reaches both',
  'a ping is answered with pong and never reaches the rules',
  'one ticket used twice at the same moment opens one line',
  'a newer Mac closes the older with 4000',
  'a wrong frame closes its line with 1008',
  "a Mac's own close is told to the phone",
  'a Mac that pinged and then closes is gone from now, not since it opened',
  'ending the phones against a line just opening always leaves it closed',
  "a room made slow opens no line, and a working Mac's line stays",
] as const;

export type CaseName = (typeof CASES)[number];
