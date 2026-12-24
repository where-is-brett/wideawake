// The lines the model's program writes, one JSON object each, made into typed events. It never throws, holds no line
// over `LINE_MAX` bytes and never reads the program's own total, which carries what the copied session had cost before.
// Words are read from the pieces of a message as they come, never from a whole message: the program writes messages of
// its own, about an error, that are not the model's.

export const LINE_MAX = 1 << 20;

/** How a refusal of a tool the program does not have begins; the tool's name follows. */
const NO_SUCH_TOOL = '<tool_use_error>Error: No such tool available: ';
const SIGN_IN = ['authentication_failed', 'oauth_org_not_allowed'];
const ALLOWANCE = ['rate_limit', 'billing_error'];
/** A refused sign-in is tried again by the program; the first tries may end with the sign-in renewed. */
const SIGN_IN_TRIES = 3;

export type Line =
  /** What the program says of itself. A field that is missing or of another form is null. */
  | { t: 'first'; version: string | null; tools: string[] | null; servers: string[] | null; asks: string | null }
  /** A message of the model begins. */
  | { t: 'message' }
  | { t: 'words'; text: string }
  /** A call is begun as its pieces come: the message may still be cut off, and then nothing ran. */
  | { t: 'call'; id: string; name: string }
  /** The whole message holds the call: it stands. */
  | { t: 'named'; id: string; name: string }
  /** A call that cannot be told apart from another. */
  | { t: 'no-id' }
  /** `refused`: the program says it has no such tool. Anything else means that the call reached a tool. */
  | { t: 'result'; id: string; refused: boolean }
  /** The tokens of one message. */
  | { t: 'used'; written: number; read: number; fresh: number; out: number }
  /** A reply ended well. */
  | { t: 'finished' }
  | { t: 'signed-out' }
  | { t: 'used-up'; until: string | null }
  /** A reply ended in another error. */
  | { t: 'failed' }
  /** A line over the limit was left out. */
  | { t: 'long' }
  | { t: 'ignored' };

export interface ProgramLines {
  /** The events of the lines that this piece of output completes. */
  take(piece: Uint8Array): Line[];
}

type Fields = Record<string, unknown>;
const fields = (v: unknown): Fields => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Fields) : {});
const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const textOf = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/** The names in a list of names, or of things with a name; null for anything else. */
function names(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  return v.map((one) => textOf(one) ?? textOf(fields(one)['name']) ?? '');
}

/** The text of a block of a result. */
const said = (block: Fields): string => textOf(block['content']) ?? textOf(fields(listOf(block['content'])[0])['text']) ?? '';

/** Whether this block of a result is the program saying that it has no tool of this name. */
export function noSuchTool(block: Record<string, unknown>, name: string): boolean {
  const text = said(block);
  const none = `${NO_SUCH_TOOL}${name}`;
  // The name ends there: a longer one is another tool.
  return block['is_error'] === true && text.startsWith(none) && !/^[\w-]/.test(text.slice(none.length));
}

export function programLines(): ProgramLines {
  let held: Uint8Array[] = [];
  let size = 0;
  /** Inside a line that is over the limit. */
  let skipping = false;

  /** Calls seen, by id, so that each is told once and its answer can be held against its name. */
  const calls = new Map<string, string>();
  const named = new Set<string>();
  let used: { written: number; read: number; fresh: number } | null = null;
  /** Words went before in this reply; a new message or block of text came after them. */
  let spoken = false;
  let parted = false;
  /** What was said of an error of this reply, and of the time the allowance is there again. */
  let error: string | null = null;
  let resets: string | null = null;

  function call(block: Fields, whole: boolean): Line[] {
    if (!/(^|_)tool_use$/.test(textOf(block['type']) ?? '')) return [];
    const id = textOf(block['id']);
    if (id === null) return [{ t: 'no-id' }];
    if (whole ? named.has(id) : calls.has(id)) return [];
    const name = textOf(block['name']) ?? '';
    calls.set(id, name);
    if (whole) named.add(id);
    return [{ t: whole ? 'named' : 'call', id, name }];
  }

  function words(text: string): Line[] {
    if (text === '') return [];
    const before = parted && spoken ? '\n\n' : '';
    spoken = true;
    parted = false;
    return [{ t: 'words', text: before + text }];
  }

  function piece(event: Fields): Line[] {
    switch (event['type']) {
      case 'message_start': {
        const usage = fields(fields(event['message'])['usage']);
        used = { written: count(usage['cache_creation_input_tokens']), read: count(usage['cache_read_input_tokens']), fresh: count(usage['input_tokens']) };
        parted = true;
        return [{ t: 'message' }];
      }
      case 'content_block_start': {
        const block = fields(event['content_block']);
        if (block['type'] === 'text') parted = true;
        return call(block, false);
      }
      case 'content_block_delta': {
        const delta = fields(event['delta']);
        return delta['type'] === 'text_delta' ? words(textOf(delta['text']) ?? '') : [];
      }
      case 'message_delta': {
        if (used === null) return [];
        const one = used;
        used = null;
        return [{ t: 'used', ...one, out: count(fields(event['usage'])['output_tokens']) }];
      }
      default:
        return [];
    }
  }

  function answers(content: unknown): Line[] {
    return listOf(content).flatMap((one): Line[] => {
      const block = fields(one);
      const id = textOf(block['tool_use_id']);
      if (block['type'] !== 'tool_result' || id === null) return [];
      const name = calls.get(id);
      // Of a call that was never seen there is no name to hold the refusal against.
      const refused = name === undefined ? block['is_error'] === true && said(block).startsWith(NO_SUCH_TOOL) : noSuchTool(block, name);
      return [{ t: 'result', id, refused }];
    });
  }

  function end(of: Fields): Line {
    const status = of['api_error_status'];
    const [word, until] = [error, resets];
    error = resets = null;
    used = null;
    spoken = parted = false;
    if (of['is_error'] !== true) return { t: 'finished' };
    if (status === 401 || (word !== null && SIGN_IN.includes(word))) return { t: 'signed-out' };
    if (status === 429 || (word !== null && ALLOWANCE.includes(word))) return { t: 'used-up', until };
    return { t: 'failed' };
  }

  function read(line: Fields): Line[] {
    switch (line['type']) {
      case 'system': {
        if (line['subtype'] === 'init') {
          return [{ t: 'first', version: textOf(line['claude_code_version']), tools: names(line['tools']), servers: names(line['mcp_servers']), asks: textOf(line['permissionMode']) }];
        }
        const refusedSignIn = line['error_status'] === 401 || SIGN_IN.includes(textOf(line['error']) ?? '');
        return line['subtype'] === 'api_retry' && refusedSignIn && count(line['attempt']) >= SIGN_IN_TRIES ? [{ t: 'signed-out' }] : [];
      }
      case 'stream_event':
        return piece(fields(line['event']));
      case 'assistant':
        error = textOf(line['error']) ?? error;
        return listOf(fields(line['message'])['content']).flatMap((block) => call(fields(block), true));
      case 'user':
        return answers(fields(line['message'])['content']);
      case 'rate_limit_event': {
        const info = fields(line['rate_limit_info']);
        // A window that is full refuses nothing by itself: only a reply in error says so.
        if (info['status'] === 'rejected') {
          const at = new Date(count(info['resetsAt']) * 1000);
          resets = count(info['resetsAt']) === 0 || Number.isNaN(at.getTime()) ? null : at.toISOString();
        }
        return [];
      }
      case 'result':
        return [end(line)];
      default:
        return [];
    }
  }

  function whole(bytes: Uint8Array[]): Line[] {
    try {
      const got = read(fields(JSON.parse(Buffer.concat(bytes).toString('utf8'))));
      return got.length === 0 ? [{ t: 'ignored' }] : got;
    } catch {
      return [{ t: 'ignored' }];
    }
  }

  return {
    take(piece) {
      const got: Line[] = [];
      for (let from = 0; from < piece.length;) {
        const at = piece.indexOf(10, from);
        const to = at < 0 ? piece.length : at;
        if (!skipping) {
          size += to - from;
          if (size > LINE_MAX) {
            skipping = true;
            held = [];
            got.push({ t: 'long' });
          } else held.push(piece.slice(from, to));
        }
        if (at >= 0) {
          if (!skipping) got.push(...whole(held));
          held = [];
          size = 0;
          skipping = false;
        }
        from = to + 1;
      }
      return got;
    },
  };
}
