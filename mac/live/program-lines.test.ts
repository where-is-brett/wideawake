import { LINE_MAX, programLines, type Line } from './program-lines.ts';

const bytes = (s: string): Uint8Array => Buffer.from(s);
const line = (o: unknown): string => `${JSON.stringify(o)}\n`;
const event = (e: unknown): string => line({ type: 'stream_event', event: e });
const events = (...text: string[]): Line[] => {
  const lines = programLines();
  return text.flatMap((t) => lines.take(bytes(t))).filter((l) => l.t !== 'ignored');
};
const words = (text: string): string => event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } });

it('reads what the program says of itself', () => {
  const said = { type: 'system', subtype: 'init', claude_code_version: '0.0.1', tools: ['Read', 'Grep'], mcp_servers: [{ name: 'made-up', status: 'connected' }], permissionMode: 'dontAsk' };
  expect(events(line(said))).toEqual([{ t: 'first', version: '0.0.1', tools: ['Read', 'Grep'], servers: ['made-up'], asks: 'dontAsk' }]);
});

it('gives null for what is missing or of another form', () => {
  expect(events(line({ type: 'system', subtype: 'init', tools: 'Read', mcp_servers: 3 }))).toEqual([{ t: 'first', version: null, tools: null, servers: null, asks: null }]);
});

it('reads words, and two lines in one piece', () => {
  expect(events(words('one ') + words('two'))).toEqual([{ t: 'words', text: 'one ' }, { t: 'words', text: 'two' }]);
});

it('joins a line that comes in pieces, cut in the middle of a character', () => {
  const all = Buffer.from(words('a \u{1f600} b'));
  const cut = all.indexOf(Buffer.from('\u{1f600}')) + 2;
  const lines = programLines();
  expect(lines.take(all.subarray(0, cut))).toEqual([]);
  expect(lines.take(all.subarray(cut))).toEqual([{ t: 'words', text: 'a \u{1f600} b' }]);
});

it('leaves out a line over the limit and reads the next one', () => {
  const lines = programLines();
  const long = 'x'.repeat(100_000);
  const got: Line[] = [];
  for (let at = 0; at <= LINE_MAX; at += long.length) got.push(...lines.take(bytes(long)));
  got.push(...lines.take(bytes(`x\n${words('after')}`)));
  expect(got).toEqual([{ t: 'long' }, { t: 'words', text: 'after' }]);
});

it('leaves out a line over the limit that comes whole', () => {
  expect(events(`${words('x'.repeat(LINE_MAX))}${words('after')}`)).toEqual([{ t: 'long' }, { t: 'words', text: 'after' }]);
});

it('throws on nothing and ignores what it does not know', () => {
  const lines = programLines();
  const odd = ['', 'not json', '3', 'null', '[]', '{}', '{"type":3}', '{"type":"stream_event"}', '{"type":"stream_event","event":{"type":"content_block_delta"}}', '{"type":"user","message":{"content":"text"}}', '{"type":"assistant"}', '{"type":"new-kind"}'];
  expect(() => lines.take(bytes(`${odd.join('\n')}\n`))).not.toThrow();
  expect(events(`${odd.join('\n')}\n`)).toEqual([]);
  expect(programLines().take(bytes('{"type":"new-kind"}\n'))).toEqual([{ t: 'ignored' }]);
});

it('tells a call as begun from its pieces and as named from the whole message, each once', () => {
  const block = { type: 'tool_use', id: 'toolu_1', name: 'Read', input: {} };
  const begun = event({ type: 'content_block_start', index: 0, content_block: block });
  const whole = line({ type: 'assistant', message: { content: [block] } });
  expect(events(begun + begun + whole + whole)).toEqual([{ t: 'call', id: 'toolu_1', name: 'Read' }, { t: 'named', id: 'toolu_1', name: 'Read' }]);
  expect(events(whole + begun)).toEqual([{ t: 'named', id: 'toolu_1', name: 'Read' }]);
});

it('says that a call has no id', () => {
  const block = { type: 'tool_use', name: 'Read', input: {} };
  expect(events(event({ type: 'content_block_start', index: 0, content_block: block }))).toEqual([{ t: 'no-id' }]);
  expect(events(line({ type: 'assistant', message: { content: [block] } }))).toEqual([{ t: 'no-id' }]);
});

it('gives a call without a name an empty one', () => {
  expect(events(event({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_1' } }))).toEqual([{ t: 'call', id: 'toolu_1', name: '' }]);
});

it.each(['server_tool_use', 'mcp_tool_use'])('reads a block of kind %s as a call', (type) => {
  const text = event({ type: 'content_block_start', index: 0, content_block: { type, id: 'toolu_1', name: 'web_search' } });
  expect(events(text)).toEqual([{ t: 'call', id: 'toolu_1', name: 'web_search' }]);
});

const answer = (content: unknown, isError: boolean): string =>
  line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', is_error: isError, content }] } });

const NONE = '<tool_use_error>Error: No such tool available: ';
/** What the answer to a call of this name is taken for. */
const refusal = (name: string, content: unknown, isError: boolean): boolean | undefined => {
  const call = event({ type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'toolu_1', name } });
  return events(call + answer(content, isError)).flatMap((l) => (l.t === 'result' ? [l.refused] : []))[0];
};

it('takes a call for refused only where the program says there is no such tool', () => {
  const none = `${NONE}Bash. Bash is disabled for this session, made up.</tool_use_error>`;
  expect(refusal('Bash', none, true)).toBe(true);
  expect(refusal('Bash', `${NONE}Bash</tool_use_error>`, true)).toBe(true);
  expect(refusal('Bash', [{ type: 'text', text: none }], true)).toBe(true);
  // A command that ran and failed is an error too.
  expect(refusal('Bash', 'Exit code 1', true)).toBe(false);
  expect(refusal('Bash', 'Permission to use Bash has been denied', true)).toBe(false);
  // The words must begin the text, and name the tool that was called.
  expect(refusal('Bash', `Exit code 1\n${none}`, true)).toBe(false);
  expect(refusal('Write', none, true)).toBe(false);
  expect(refusal('Bash', `${NONE}BashOutput</tool_use_error>`, true)).toBe(false);
  expect(refusal('Bash', 'no such file', false)).toBe(false);
  expect(refusal('Bash', none, false)).toBe(false);
  // An answer to no call that was seen: the refusal of a tool that is not there is one all the same.
  expect(events(answer(none, true))).toEqual([{ t: 'result', id: 'toolu_1', refused: true }]);
  expect(events(answer('Exit code 1', true))).toEqual([{ t: 'result', id: 'toolu_1', refused: false }]);
  expect(events(answer(none, false))).toEqual([{ t: 'result', id: 'toolu_1', refused: false }]);
});

const retry = (attempt: number, status: number | null, error: string): string =>
  line({ type: 'system', subtype: 'api_retry', attempt, max_retries: 10, retry_delay_ms: 600, error_status: status, error });

it.each([
  ['a status of 401', 401, 'unknown'],
  ['the word of a sign-in', null, 'authentication_failed'],
  ['an organisation that may not', 403, 'oauth_org_not_allowed'],
])('takes the third try again after %s for a refused sign-in', (_name, status, error) => {
  expect(events(retry(1, status, error) + retry(2, status, error))).toEqual([]);
  expect(events(retry(3, status, error))).toEqual([{ t: 'signed-out' }]);
  expect(events(retry(4, status, error))).toEqual([{ t: 'signed-out' }]);
});

it('ends nothing for another try again', () => {
  expect(events(retry(9, 429, 'rate_limit') + retry(9, null, 'unknown') + retry(9, 529, 'server_error'))).toEqual([]);
});

it('takes no words from a whole message, and ignores a change of model', () => {
  const synthetic = line({ type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: 'API Error: made up' }] } });
  expect(events(line({ type: 'system', subtype: 'model_fallback' }) + synthetic)).toEqual([]);
});

const starts = (): string => event({ type: 'message_start', message: {} });
const block = (): string => event({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } });
const textOf = (...text: string[]): string => events(...text).map((l) => (l.t === 'words' ? l.text : '')).join('');

it('puts a blank line between the words of two messages, and of two blocks of text', () => {
  expect(textOf(starts(), block(), words('a'), words('b'), starts(), block(), words('c'), block(), words('d'))).toBe('ab\n\nc\n\nd');
});

it('puts no blank line where no words went before or none follow', () => {
  expect(textOf(starts(), block(), starts(), block(), words('a'), starts(), block())).toBe('a');
  expect(textOf(starts(), block(), words('a'), starts(), starts(), block(), words(''), words('b'))).toBe('a\n\nb');
});

it.each([
  ['well', line({ type: 'result', subtype: 'success', is_error: false })],
  ['in error', line({ type: 'result', subtype: 'success', is_error: true })],
])('begins the reply after one that ended %s with no blank line', (_name, end) => {
  expect(textOf(starts(), words('a'), end, starts(), block(), words('b'))).toBe('ab');
});

it('counts the tokens of each message, and reads no total', () => {
  const message = (fresh: number, written: number, read: number, out: number): string =>
    event({ type: 'message_start', message: { usage: { input_tokens: fresh, cache_creation_input_tokens: written, cache_read_input_tokens: read, output_tokens: 1 } } }) +
    event({ type: 'message_delta', delta: {}, usage: { output_tokens: out } }) +
    event({ type: 'message_stop' });
  const total = line({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 99, usage: { input_tokens: 900_000, output_tokens: 900_000 } });
  expect(events(message(3, 100, 0, 7) + message(4, 5, 100, 9) + total)).toEqual([
    { t: 'message' },
    { t: 'used', written: 100, read: 0, fresh: 3, out: 7 },
    { t: 'message' },
    { t: 'used', written: 5, read: 100, fresh: 4, out: 9 },
    { t: 'finished' },
  ]);
});

const failed = (status: number | null): string => line({ type: 'result', subtype: 'success', is_error: true, api_error_status: status, result: 'made up' });
const said = (error: string): string => line({ type: 'assistant', message: { content: [{ type: 'text', text: 'made up' }] }, error });
const allowance = (status: string, resetsAt?: number): string => line({ type: 'rate_limit_event', rate_limit_info: { status, ...(resetsAt === undefined ? {} : { resetsAt }) } });

it.each([
  ['a status of 401', failed(401)],
  ['the word of the message', said('authentication_failed') + failed(null)],
  ['an organisation that may not', said('oauth_org_not_allowed') + failed(403)],
])('reads a refused sign-in from %s', (_name, text) => {
  expect(events(text)).toEqual([{ t: 'signed-out' }]);
});

it('reads an allowance used up, with its time', () => {
  const at = Date.UTC(2030, 0, 2, 3, 4, 5);
  expect(events(allowance('rejected', at / 1000) + said('rate_limit') + failed(429))).toEqual([{ t: 'used-up', until: '2030-01-02T03:04:05.000Z' }]);
  expect(events(said('rate_limit') + failed(429))).toEqual([{ t: 'used-up', until: null }]);
  expect(events(said('billing_error') + failed(null))).toEqual([{ t: 'used-up', until: null }]);
  expect(events(allowance('rejected', 1e300) + failed(429))).toEqual([{ t: 'used-up', until: null }]);
});

it('takes a reply that ends well as ended well, whatever was said of the allowance', () => {
  const ok = line({ type: 'result', subtype: 'success', is_error: false });
  expect(events(allowance('rejected', 1_900_000_000) + ok)).toEqual([{ t: 'finished' }]);
  expect(events(allowance('allowed_warning', 1_900_000_000) + failed(529))).toEqual([{ t: 'failed' }]);
});

it('gives one end for a reply in error, and the next reply starts clean', () => {
  const ok = line({ type: 'result', subtype: 'success', is_error: false });
  expect(events(said('authentication_failed') + failed(401) + ok + failed(500))).toEqual([{ t: 'signed-out' }, { t: 'finished' }, { t: 'failed' }]);
  expect(events(line({ type: 'result', subtype: 'error_during_execution', is_error: true }))).toEqual([{ t: 'failed' }]);
});
