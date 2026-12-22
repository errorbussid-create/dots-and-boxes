import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import WebSocket from 'ws';
import { createApp } from '../server/app.js';

let app, base;
before(async () => {
  app = createApp();
  app.server.listen(0, '127.0.0.1');
  await once(app.server, 'listening');
  base = `127.0.0.1:${app.server.address().port}`;
});
after(() => app.close());

/** A test client that queues messages so none are missed. */
async function client(options) {
  const ws = new WebSocket(`ws://${base}/ws`, options);
  const queue = [];
  let wake;
  ws.on('message', (d) => { queue.push(JSON.parse(d)); wake?.(); });
  await once(ws, 'open');
  return {
    ws,
    send: (m) => ws.send(typeof m === 'string' ? m : JSON.stringify(m)),
    async next(type) {
      for (;;) {
        const i = queue.findIndex((m) => m.type === type);
        if (i !== -1) return queue.splice(0, i + 1).at(-1);
        await new Promise((r) => { wake = r; });
      }
    },
    drain: () => queue.splice(0),
  };
}

async function pair(size = 3) {
  const a = await client();
  a.send({ type: 'create', name: 'Asha', size });
  const ja = await a.next('joined');
  const b = await client();
  b.send({ type: 'join', code: ja.code, name: 'Ben' });
  const jb = await b.next('joined');
  await a.next('state'); await a.next('state'); await b.next('state');
  return { a, b, code: ja.code, ta: ja.token, tb: jb.token };
}

test('two players join, moves sync, and bad moves are rejected', async () => {
  const { a, b } = await pair();
  b.send({ type: 'move', round: 1, o: 'h', r: 0, c: 0 });
  assert.match((await b.next('error')).message, /not your turn/);
  assert.equal((await b.next('state')).state.game.h[0][0], null); // resync after a rejection
  a.send({ type: 'move', round: 1, o: 'h', r: 0, c: 0 });
  const [sa, sb] = [await a.next('state'), await b.next('state')];
  assert.equal(sa.state.game.h[0][0], 0);
  assert.equal(sb.state.game.turn, 1);
  assert.ok(!JSON.stringify(sa).includes('token'));
  b.send({ type: 'move', round: 1, o: 'h', r: 0, c: 0 });
  assert.match((await b.next('error')).message, /already drawn/);
  b.send({ type: 'move', round: 9, o: 'h', r: 1, c: 0 });
  assert.equal((await b.next('error')).code, 'stale');
  a.ws.close(); b.ws.close();
});

test('a full room refuses a third player', async () => {
  const { a, b, code } = await pair();
  const c = await client();
  c.send({ type: 'join', code, name: 'Cy', token: 'guess', spareTokens: ['guess'] });
  assert.equal((await c.next('error')).code, 'room_full');
  a.ws.close(); b.ws.close(); c.ws.close();
});

test('reconnecting with a token restores the seat and the board', async () => {
  const { a, b, code, ta } = await pair();
  a.send({ type: 'move', round: 1, o: 'v', r: 1, c: 1 });
  await b.next('state');
  a.ws.close();
  assert.equal((await b.next('state')).state.players[0].connected, false);
  const a2 = await client();
  a2.send({ type: 'join', code: code.toLowerCase(), spareTokens: [ta] });
  assert.equal((await a2.next('joined')).you, 0);
  const { state } = await a2.next('state');
  assert.equal(state.players[0].name, 'Asha');
  assert.equal(state.game.v[1][1], 0);
  assert.equal((await b.next('state')).state.players[0].connected, true);
  a2.ws.close(); b.ws.close();
});

test('a newer connection with the same token replaces the old one', async () => {
  const { a, b, code, ta } = await pair();
  const closed = once(a.ws, 'close');
  const a2 = await client();
  a2.send({ type: 'join', code, token: ta });
  assert.equal((await closed)[0], 4001);
  assert.equal((await b.next('state')).state.players[0].connected, true);
  a2.ws.close(); b.ws.close();
});

test('rematch needs both players and swaps who starts', async () => {
  const { a, b } = await pair();
  a.send({ type: 'rematch' });
  assert.equal((await a.next('error')).code, 'not_over');
  a.drain(); b.drain();
  let state = { game: { h: createRows(4, 3), v: createRows(3, 4), turn: 0 } };
  for (const o of ['h', 'v']) {
    for (let r = 0; r < state.game[o].length; r++) {
      for (let c = 0; c < state.game[o][r].length; c++) {
        const p = state.game.turn === 0 ? a : b;
        p.send({ type: 'move', round: 1, o, r, c });
        ({ state } = await a.next('state'));
        await b.next('state');
      }
    }
  }
  assert.equal(state.game.over, true);
  a.send({ type: 'rematch' });
  assert.deepEqual((await b.next('state')).state.rematch, [true, false]);
  b.send({ type: 'rematch' });
  const next = (await b.next('state')).state;
  assert.equal(next.round, 2);
  assert.equal(next.game.turn, 1);
  assert.deepEqual(next.game.scores, [0, 0]);
  a.ws.close(); b.ws.close();
});

const createRows = (rows, cols) => Array.from({ length: rows }, () => Array(cols).fill(null));

test('garbage input does not crash the server', async () => {
  const c = await client();
  for (const bad of ['nope', 'null', '5', '{}', '{"type":"move"}', '{"type":"join","code":{}}']) {
    c.send(bad);
    assert.ok((await c.next('error')).code);
  }
  c.send({ type: 'ping' });
  await c.next('pong');
  const closed = once(c.ws, 'close');
  c.send('x'.repeat(5000));
  assert.equal((await closed)[0], 1009);
});

test('foreign origins are refused and only listed files are served', async () => {
  await assert.rejects(client({ origin: 'https://evil.example' }), /401/);
  assert.equal((await fetch(`http://${base}/healthz`)).status, 200);
  assert.equal((await fetch(`http://${base}/`)).status, 200);
  for (const path of ['/../server/app.js', '/%2e%2e/package.json', '/.env', '/constructor']) {
    assert.equal((await fetch(`http://${base}${path}`)).status, 404, path);
  }
});
