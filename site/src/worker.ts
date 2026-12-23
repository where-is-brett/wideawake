// The file a deploy names. It alone imports from the host and uses the host's globals, so that index.ts stays one that
// Node can load.

import { DurableObject } from 'cloudflare:workers';
import { roomClass } from './room.ts';
import type { HostParts, HostSocket } from './room.ts';

export { default } from './index.ts';

declare const WebSocketPair: new () => { 0: unknown; 1: HostSocket };
declare const WebSocketRequestResponsePair: new (request: string, response: string) => unknown;

const parts: HostParts = {
  pair() {
    const pair = new WebSocketPair();
    return { client: pair[0], server: pair[1] };
  },
  pong: () => new WebSocketRequestResponsePair('ping', 'pong'),
  upgrade(client, protocol) {
    const headers: Record<string, string> = protocol === null ? {} : { 'Sec-WebSocket-Protocol': protocol };
    return new Response(null, { status: 101, headers, webSocket: client } as ResponseInit);
  },
};

export class Room extends roomClass(DurableObject, parts) {}
