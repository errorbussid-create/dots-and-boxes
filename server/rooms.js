// In-memory rooms. Knows nothing about sockets beyond `send` and `close`.
import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { createGame, applyMove, isValidSize, DEFAULT_SIZE } from '../public/game.js';

// No 0/O/1/I/L so codes are easy to read aloud.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 6;
export const CODE_PATTERN = new RegExp(`^[${ALPHABET}]{${CODE_LENGTH}}$`);

export function cleanName(value, fallback) {
  if (typeof value !== 'string') return fallback;
  const name = value
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '') // control and invisible characters
    .replace(/\s+/g, ' ')
    .trim();
  return [...name].slice(0, 20).join('').trim() || fallback;
}

const newToken = () => randomBytes(24).toString('base64url');

function sameToken(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export class GameError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export class RoomStore {
  constructor({ maxRooms = 500, ttlMs = 60 * 60 * 1000 } = {}) {
    this.rooms = new Map();
    this.maxRooms = maxRooms;
    this.ttlMs = ttlMs;
  }

  create({ name, size }) {
    if (this.rooms.size >= this.maxRooms) this.sweep();
    if (this.rooms.size >= this.maxRooms) {
      throw new GameError('server_full', 'The server is full. Please try again later.');
    }
    let code;
    do {
      code = Array.from({ length: CODE_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
    } while (this.rooms.has(code));

    const boardSize = isValidSize(size) ? size : DEFAULT_SIZE;
    const room = {
      code,
      seats: [null, null],
      game: createGame(boardSize),
      round: 1,
      starter: 0,
      rematch: [false, false],
      touched: Date.now(),
    };
    this.rooms.set(code, room);
    return room;
  }

  get(code) {
    const room = typeof code === 'string' ? this.rooms.get(code.toUpperCase()) : null;
    if (!room) throw new GameError('no_room', 'That room does not exist or has expired.');
    return room;
  }

  /**
   * Seat a connection. In order of preference:
   *  1. `token` (this tab's own seat) - takes over even if the old socket looks alive.
   *  2. `spareTokens` (seats this browser held before) - only if disconnected.
   *  3. A free seat.
   */
  join(room, conn, { name, token, spareTokens } = {}) {
    let index = room.seats.findIndex((s) => s && sameToken(s.token, token));
    if (index === -1 && Array.isArray(spareTokens)) {
      const spares = spareTokens.slice(0, 4);
      index = room.seats.findIndex(
        (s) => s && !s.conn && spares.some((t) => sameToken(s.token, t)),
      );
    }

    if (index === -1) {
      index = room.seats.indexOf(null);
      if (index === -1) throw new GameError('room_full', 'This room already has two players.');
      room.seats[index] = {
        name: cleanName(name, `Player ${index + 1}`),
        token: newToken(),
        conn: null,
      };
    }

    const seat = room.seats[index];
    if (seat.conn && seat.conn !== conn) seat.conn.close(4001, 'replaced');
    seat.conn = conn;
    room.touched = Date.now();
    return { index, token: seat.token };
  }

  disconnect(room, conn) {
    const seat = room.seats.find((s) => s?.conn === conn);
    if (!seat) return false; // already replaced by a newer connection
    seat.conn = null;
    room.touched = Date.now();
    return true;
  }

  move(room, player, { o, r, c, round }) {
    if (!room.seats[0] || !room.seats[1]) {
      throw new GameError('not_ready', 'Waiting for a second player.');
    }
    // Stops a late click from the previous round landing on the new board.
    if (round !== room.round) throw new GameError('stale', 'That round has already ended.');
    const result = applyMove(room.game, player, { o, r, c });
    if (!result.ok) throw new GameError('bad_move', result.error);
    room.touched = Date.now();
  }

  /** A rematch starts once both players ask. The other player then starts. */
  rematch(room, player) {
    if (!room.game.over) throw new GameError('not_over', 'The game is still in progress.');
    room.rematch[player] = true;
    room.touched = Date.now();
    if (room.rematch[0] && room.rematch[1]) {
      room.starter = 1 - room.starter;
      room.game = createGame(room.game.size, room.starter);
      room.rematch = [false, false];
      room.round += 1;
    }
  }

  /** The public view of a room. Never includes tokens. */
  snapshot(room) {
    return {
      code: room.code,
      players: room.seats.map((s) => s && { name: s.name, connected: Boolean(s.conn) }),
      game: room.game,
      round: room.round,
      rematch: room.rematch,
    };
  }

  /** Drop rooms nobody is connected to once they have been idle for the TTL. */
  sweep(now = Date.now()) {
    for (const [code, room] of this.rooms) {
      const occupied = room.seats.some((s) => s?.conn);
      if (!occupied && now - room.touched >= this.ttlMs) this.rooms.delete(code);
    }
  }
}
