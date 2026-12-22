// HTTP static files + WebSocket protocol.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { WebSocketServer } from 'ws';
import { RoomStore, GameError, CODE_PATTERN } from './rooms.js';

// Explicit allow-list: no request path is ever turned into a file path.
const FILES = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/styles.css': ['styles.css', 'text/css; charset=utf-8'],
  '/client.js': ['client.js', 'text/javascript; charset=utf-8'],
  '/board.js': ['board.js', 'text/javascript; charset=utf-8'],
  '/game.js': ['game.js', 'text/javascript; charset=utf-8'],
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'",
};

const MESSAGES_PER_10_SECONDS = 60;

export function createApp({
  allowedOrigins = [],
  maxRooms,
  ttlMs,
  heartbeatMs = 15_000,
} = {}) {
  const store = new RoomStore({ maxRooms, ttlMs });

  const server = createServer(async (req, res) => {
    const path = req.url.split('?')[0];
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end();
      return;
    }
    if (path === '/healthz') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, rooms: store.rooms.size }));
      return;
    }
    if (!Object.hasOwn(FILES, path)) {
      res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
      return;
    }
    const [file, type] = FILES[path];
    try {
      const body = await readFile(new URL(`../public/${file}`, import.meta.url));
      res.writeHead(200, { ...SECURITY_HEADERS, 'Content-Type': type, 'Cache-Control': 'no-cache' });
      res.end(req.method === 'HEAD' ? undefined : body);
    } catch (err) {
      console.error(err);
      res.writeHead(500).end();
    }
  });

  // Browsers always send Origin on WebSocket upgrades; block other sites.
  function originAllowed({ origin, req }) {
    if (!origin) return true; // non-browser clients
    if (allowedOrigins.length) return allowedOrigins.includes(origin);
    try {
      return new URL(origin).host === req.headers.host;
    } catch {
      return false;
    }
  }

  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: 2048,
    verifyClient: originAllowed,
  });

  const send = (ws, message) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
  };

  function broadcast(room) {
    const state = store.snapshot(room);
    for (const seat of room.seats) {
      if (seat?.conn) send(seat.conn, { type: 'state', state });
    }
  }

  function leave(ws) {
    const { room } = ws;
    ws.room = ws.player = undefined;
    if (room && store.disconnect(room, ws)) broadcast(room);
  }

  function enter(ws, room, options) {
    const { index, token } = store.join(room, ws, options);
    ws.room = room;
    ws.player = index;
    send(ws, { type: 'joined', code: room.code, you: index, token });
    broadcast(room);
  }

  function handle(ws, msg) {
    switch (msg.type) {
      case 'ping':
        return send(ws, { type: 'pong' });
      case 'create': {
        if (ws.room) throw new GameError('already_joined', 'You are already in a room.');
        return enter(ws, store.create(msg), { name: msg.name });
      }
      case 'join': {
        if (ws.room) throw new GameError('already_joined', 'You are already in a room.');
        const code = typeof msg.code === 'string' ? msg.code.toUpperCase() : '';
        if (!CODE_PATTERN.test(code)) throw new GameError('no_room', 'That room code is not valid.');
        return enter(ws, store.get(code), msg);
      }
      case 'move':
      case 'rematch': {
        if (!ws.room) throw new GameError('not_joined', 'Join a room first.');
        if (msg.type === 'move') store.move(ws.room, ws.player, msg);
        else store.rematch(ws.room, ws.player);
        return broadcast(ws.room);
      }
      default:
        throw new GameError('bad_message', 'Unknown message type.');
    }
  }

  wss.on('connection', (ws) => {
    ws.alive = true;
    let windowStart = Date.now();
    let count = 0;

    ws.on('pong', () => { ws.alive = true; });
    ws.on('error', () => {}); // oversized or malformed frames; 'close' follows
    ws.on('close', () => leave(ws));
    ws.on('message', (data, isBinary) => {
      const now = Date.now();
      if (now - windowStart > 10_000) { windowStart = now; count = 0; }
      if (++count > MESSAGES_PER_10_SECONDS) return ws.close(1008, 'rate limit');

      let msg;
      try {
        msg = isBinary ? null : JSON.parse(data.toString());
      } catch {
        msg = null;
      }
      try {
        if (!msg || typeof msg !== 'object') throw new GameError('bad_message', 'Malformed message.');
        handle(ws, msg);
      } catch (err) {
        if (!(err instanceof GameError)) {
          console.error(err);
          return send(ws, { type: 'error', code: 'internal', message: 'Something went wrong.' });
        }
        send(ws, { type: 'error', code: err.code, message: err.message });
        // Resync a client whose view has drifted.
        if (ws.room) send(ws, { type: 'state', state: store.snapshot(ws.room) });
      }
    });
  });

  // Detect dead connections (closed laptop lid, lost mobile signal).
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) { ws.terminate(); continue; }
      ws.alive = false;
      ws.ping();
    }
  }, heartbeatMs);
  const sweeper = setInterval(() => store.sweep(), 60_000);

  function close() {
    clearInterval(heartbeat);
    clearInterval(sweeper);
    for (const ws of wss.clients) ws.terminate();
    wss.close();
    server.closeAllConnections();
    return new Promise((resolve) => server.close(resolve));
  }

  return { server, store, close };
}
