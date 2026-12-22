import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, applyMove, MIN_SIZE, MAX_SIZE } from '../public/game.js';

const line = (o, r, c) => ({ o, r, c });

test('closing a box claims it and keeps the turn', () => {
  const g = createGame(3);
  applyMove(g, 0, line('h', 0, 0));
  applyMove(g, 1, line('h', 1, 0));
  applyMove(g, 0, line('v', 0, 0));
  assert.deepEqual(applyMove(g, 1, line('v', 0, 1)), { ok: true, claimed: 1 });
  assert.equal(g.boxes[0][0], 1);
  assert.deepEqual(g.scores, [0, 1]);
  assert.equal(g.turn, 1);
});

test('one line can close two boxes', () => {
  const g = createGame(3);
  const outline = [['h', 0, 0], ['h', 1, 0], ['v', 0, 0], ['h', 0, 1], ['h', 1, 1], ['v', 0, 2]];
  for (const m of outline) applyMove(g, g.turn, line(...m));
  assert.equal(applyMove(g, g.turn, line('v', 0, 1)).claimed, 2);
});

test('illegal moves are rejected without changing anything', () => {
  const g = createGame(3);
  applyMove(g, 0, line('h', 0, 0));
  const before = structuredClone(g);
  const bad = [
    [0, line('h', 0, 1)], // out of turn
    [1, line('h', 0, 0)], // already drawn
    [1, line('h', 4, 0)], [1, line('h', 0, 3)], [1, line('v', 3, 0)], [1, line('v', 0, -1)],
    [1, line('x', 0, 0)], [1, line('h', 0.5, 0)], [1, line('h', '1', 0)],
    [1, line('__proto__', 0, 0)], [1, null],
  ];
  for (const [player, move] of bad) assert.equal(applyMove(g, player, move).ok, false);
  assert.deepEqual(g, before);
});

test('every size plays to completion', () => {
  for (let size = MIN_SIZE; size <= MAX_SIZE; size++) {
    const g = createGame(size);
    for (const o of ['h', 'v']) {
      g[o].forEach((row, r) => row.forEach((_, c) => applyMove(g, g.turn, line(o, r, c))));
    }
    assert.equal(g.over, true);
    assert.equal(g.scores[0] + g.scores[1], size * size);
    assert.notEqual(g.winner, null);
    assert.equal(applyMove(g, g.turn, line('h', 0, 0)).ok, false);
  }
});

test('sizes outside the allowed range are refused', () => {
  for (const size of [1, 11, 4.5, '5', NaN]) assert.throws(() => createGame(size), RangeError);
});
