// Pure game rules. The server imports this file as the authority for online
// games, and the browser imports the same file for local two-player games.

export const MIN_SIZE = 2; // boxes per side
export const MAX_SIZE = 10; // larger boards are too fiddly to tap on a phone
export const DEFAULT_SIZE = 4;
export const isValidSize = (size) =>
  Number.isInteger(size) && size >= MIN_SIZE && size <= MAX_SIZE;

/**
 * Horizontal lines: h[row][col], row 0..size, col 0..size-1
 * Vertical lines:   v[row][col], row 0..size-1, col 0..size
 * Each entry is null (not drawn) or the index (0 or 1) of the player who drew it.
 */
export function createGame(size = DEFAULT_SIZE, firstPlayer = 0) {
  if (!isValidSize(size)) throw new RangeError('Unsupported board size');
  if (firstPlayer !== 0 && firstPlayer !== 1) throw new RangeError('Bad first player');
  const grid = (rows, cols) =>
    Array.from({ length: rows }, () => Array(cols).fill(null));
  return {
    size,
    h: grid(size + 1, size),
    v: grid(size, size + 1),
    boxes: grid(size, size),
    scores: [0, 0],
    turn: firstPlayer,
    over: false,
    winner: null, // 0, 1 or 'tie' once over
    last: null, // the most recent line
  };
}

function isBoxClosed(g, r, c) {
  return (
    g.h[r][c] !== null &&
    g.h[r + 1][c] !== null &&
    g.v[r][c] !== null &&
    g.v[r][c + 1] !== null
  );
}

/**
 * Apply a move, mutating `g` only if the move is legal.
 * Returns { ok: true, claimed } or { ok: false, error }.
 */
export function applyMove(g, player, move) {
  if (g.over) return { ok: false, error: 'The game is over.' };
  if (player !== g.turn) return { ok: false, error: 'It is not your turn.' };

  const { o, r, c } = move ?? {};
  if ((o !== 'h' && o !== 'v') || !Number.isInteger(r) || !Number.isInteger(c)) {
    return { ok: false, error: 'Invalid move.' };
  }
  const lines = g[o];
  if (r < 0 || r >= lines.length || c < 0 || c >= lines[0].length) {
    return { ok: false, error: 'That line is off the board.' };
  }
  if (lines[r][c] !== null) return { ok: false, error: 'That line is already drawn.' };

  lines[r][c] = player;
  g.last = { o, r, c };

  // A line touches at most two boxes.
  const neighbours = o === 'h' ? [[r - 1, c], [r, c]] : [[r, c - 1], [r, c]];
  let claimed = 0;
  for (const [br, bc] of neighbours) {
    if (br < 0 || bc < 0 || br >= g.size || bc >= g.size) continue;
    if (g.boxes[br][bc] === null && isBoxClosed(g, br, bc)) {
      g.boxes[br][bc] = player;
      g.scores[player] += 1;
      claimed += 1;
    }
  }

  if (g.scores[0] + g.scores[1] === g.size * g.size) {
    g.over = true;
    const [a, b] = g.scores;
    g.winner = a === b ? 'tie' : a > b ? 0 : 1;
  } else if (claimed === 0) {
    g.turn = 1 - player;
  }
  return { ok: true, claimed };
}
