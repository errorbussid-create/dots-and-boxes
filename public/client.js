import { createGame, applyMove, isValidSize, DEFAULT_SIZE } from './game.js';
import { createBoard } from './board.js';

const $ = (id) => document.getElementById(id);

// Storage can be unavailable (private mode, blocked site data).
const storage = (kind) => ({
  get(key) { try { return window[kind].getItem(key); } catch { return null; } },
  set(key, value) { try { window[kind].setItem(key, value); } catch { /* optional */ } },
});
const tab = storage('sessionStorage'); // this tab's seat: survives refresh
const browser = storage('localStorage'); // survives closing the tab

const tokenKey = (code) => `dab:token:${code}`;
const spareTokens = (code) => {
  try { return JSON.parse(browser.get(tokenKey(code))) || []; } catch { return []; }
};
function rememberToken(code, token) {
  tab.set(tokenKey(code), token);
  const rest = spareTokens(code).filter((t) => t !== token);
  browser.set(tokenKey(code), JSON.stringify([token, ...rest].slice(0, 2)));
}

let mode = 'home'; // 'home' | 'online' | 'local'
let board = null;

// Online session
let socket = null;
let session = null; // { code, name, size }
let me = null;
let room = null;
let online = false; // socket is open and we hold a seat
let pending = false; // a move is in flight
let retries = 0;
let retryTimer = null;
let pongTimer = null;

// Local session
let local = null; // { game, names, starter }

/* ---------- connection ---------- */

function connect() {
  clearTimeout(retryTimer);
  const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
  const ws = new WebSocket(url);
  socket = ws;

  ws.onopen = () => {
    if (ws !== socket) return;
    if (session.code) {
      ws.send(JSON.stringify({
        type: 'join',
        code: session.code,
        name: session.name,
        token: tab.get(tokenKey(session.code)),
        spareTokens: spareTokens(session.code),
      }));
    } else {
      ws.send(JSON.stringify({ type: 'create', name: session.name, size: session.size }));
    }
  };
  ws.onmessage = (event) => {
    if (ws !== socket) return;
    onMessage(JSON.parse(event.data));
  };
  ws.onclose = (event) => {
    if (ws !== socket) return;
    socket = null;
    online = false;
    pending = false;
    clearTimeout(pongTimer);
    if (event.code === 4001) {
      return fail('This game was opened in another tab, so this one has been disconnected.');
    }
    // Back off: 0.5s, 1s, 2s, 4s, then every 8s.
    retryTimer = setTimeout(connect, Math.min(500 * 2 ** retries++, 8000));
    render();
  };
}

function send(message) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

function disconnect() {
  clearTimeout(retryTimer);
  clearTimeout(pongTimer);
  const ws = socket;
  socket = null;
  ws?.close();
  online = false;
  pending = false;
}

function onMessage(msg) {
  if (msg.type === 'joined') {
    me = msg.you;
    session.code = msg.code;
    rememberToken(msg.code, msg.token);
    online = true;
    retries = 0;
    history.replaceState(null, '', `?room=${msg.code}`);
  } else if (msg.type === 'state') {
    room = msg.state;
    pending = false;
    render();
  } else if (msg.type === 'pong') {
    clearTimeout(pongTimer);
  } else if (msg.type === 'error') {
    pending = false;
    if (msg.code === 'no_room' || msg.code === 'room_full' || msg.code === 'server_full') {
      fail(msg.message);
    } else {
      toast(msg.message);
    }
  }
}

// Phones often keep a dead socket after sleeping, so check when we come back.
function probe() {
  if (mode !== 'online' || document.visibilityState !== 'visible') return;
  if (!socket) { if (session) { retries = 0; connect(); } return; }
  if (socket.readyState !== WebSocket.OPEN) return;
  clearTimeout(pongTimer);
  send({ type: 'ping' });
  pongTimer = setTimeout(() => {
    // Abandon the zombie socket without waiting for its close handshake.
    disconnect();
    connect();
    render();
  }, 4000);
}
document.addEventListener('visibilitychange', probe);
window.addEventListener('online', probe);

/* ---------- screens ---------- */

function show(screen) {
  $('home').hidden = screen !== 'home';
  $('game').hidden = screen !== 'game';
}

function goHome(message = '') {
  disconnect();
  mode = 'home';
  session = room = local = board = me = null;
  const invite = new URLSearchParams(location.search).get('room');
  $('home').classList.toggle('invited', Boolean(invite));
  $('invite-code').textContent = invite ? invite.toUpperCase() : '';
  $('primary').textContent = invite ? 'Join game' : 'Create online room';
  $('home-error').textContent = message;
  $('home-error').hidden = !message;
  $('name').value = browser.get('dab:name') || '';
  show('home');
}

function fail(message) {
  history.replaceState(null, '', location.pathname);
  goHome(message);
}

function startOnline(code) {
  mode = 'online';
  const name = $('name').value.trim();
  browser.set('dab:name', name);
  session = { code, name, size: chosenSize() };
  retries = 0;
  show('game');
  render();
  connect();
}

function startLocal() {
  history.replaceState(null, '', location.pathname);
  mode = 'local';
  const names = [$('local-1').value.trim() || 'Player 1', $('local-2').value.trim() || 'Player 2'];
  local = { game: createGame(chosenSize()), names, starter: 0 };
  show('game');
  render();
}

const picked = () => document.querySelector('input[name="size"]:checked')?.value;
const chosenSize = () =>
  Number(picked() === 'custom' ? $('custom-size').value : picked()) || DEFAULT_SIZE;

function updateCustom() {
  const custom = picked() === 'custom';
  const n = Number($('custom-size').value);
  $('custom').hidden = !custom;
  $('custom-total').textContent = isValidSize(n)
    ? `${n}×${n} = ${n * n} boxes`
    : 'Enter a whole number from 2 to 10.';
}

/** Blocks starting a new game with a bad custom size. */
function sizeOk() {
  if (picked() !== 'custom' || isValidSize(Number($('custom-size').value))) return true;
  updateCustom();
  $('custom-size').focus();
  return false;
}

/* ---------- moves ---------- */

function onBoardMove(move) {
  if (mode === 'local') {
    applyMove(local.game, local.game.turn, move);
    render();
  } else if (online && !pending) {
    pending = true; // the server's reply is the only thing that draws the line
    send({ type: 'move', round: room.round, ...move });
  }
}

function onRematch() {
  if (mode === 'local') {
    local.starter = 1 - local.starter;
    local.game = createGame(local.game.size, local.starter);
    render();
  } else {
    send({ type: 'rematch' });
  }
}

/* ---------- rendering ---------- */

const initial = (name) => [...name.trim()][0]?.toUpperCase() ?? '?';

function view() {
  if (mode === 'local') {
    return {
      game: local.game,
      players: local.names.map((name) => ({ name, connected: true })),
      ready: true,
    };
  }
  if (!room) return null;
  return { game: room.game, players: room.players, ready: room.players.every(Boolean) };
}

function statusText({ game, players, ready }) {
  const isLocal = mode === 'local';
  if (!isLocal && !online) return 'Reconnecting…';
  if (!ready) return 'Waiting for your opponent to join…';
  if (game.over) {
    if (game.winner === 'tie') return "It's a tie!";
    return game.winner === me ? 'You win!' : `${players[game.winner].name} wins!`;
  }
  const other = !isLocal && players[1 - me];
  if (other && !other.connected) {
    return `${other.name} disconnected. Their seat is being held.`;
  }
  if (isLocal) return `${players[game.turn].name}'s turn`;
  return game.turn === me ? 'Your turn' : `${players[game.turn].name}'s turn`;
}

function render() {
  if (mode === 'home') return;
  const v = view();
  const isOnline = mode === 'online';

  $('invite').hidden = !(isOnline && room && !v.ready);
  $('play').hidden = !v;
  if (!v) {
    $('status').textContent = 'Connecting…';
    $('result').hidden = true;
    return;
  }
  const { game, players, ready } = v;
  if (isOnline && room) $('invite-link').value = `${location.origin}${location.pathname}?room=${room.code}`;

  players.forEach((player, i) => {
    const card = $(`player-${i}`);
    card.classList.toggle('active', ready && !game.over && game.turn === i);
    card.classList.toggle('empty', !player);
    card.querySelector('.name').textContent = player ? player.name : 'Open seat';
    card.querySelector('.you').hidden = !(isOnline && me === i);
    card.querySelector('.score').textContent = game.scores[i];

    const conn = card.querySelector('.conn');
    // Without our own connection, we can't vouch for anyone's status.
    const state = !player ? 'waiting'
      : !isOnline ? 'local'
      : !online ? (i === me ? 'reconnecting' : 'unknown')
      : player.connected ? 'online' : 'offline';
    conn.dataset.state = state;
    conn.textContent = {
      waiting: 'Waiting', local: 'This device', reconnecting: 'Reconnecting',
      unknown: 'Unknown', online: 'Connected', offline: 'Disconnected',
    }[state];
  });

  const status = statusText(v);
  if ($('status').textContent !== status) $('status').textContent = status;

  if (!board || board.size !== game.size || !$('board').hasChildNodes()) {
    board = createBoard($('board'), game.size, onBoardMove);
  }
  const canMove = ready && !game.over && (!isOnline || (online && game.turn === me));
  board.update(game, { canMove, initials: players.map((p) => (p ? initial(p.name) : '')) });

  $('result').hidden = !game.over;
  if (game.over) {
    $('result-title').textContent = status === 'Reconnecting…' ? 'Game over' : status;
    $('result-score').textContent =
      `${players[0].name} ${game.scores[0]} : ${game.scores[1]} ${players[1].name}`;
    const mine = isOnline && room.rematch[me];
    const theirs = isOnline && room.rematch[1 - me];
    $('rematch').disabled = isOnline && (mine || !online);
    $('rematch').textContent = mine ? 'Waiting for opponent…' : theirs ? 'Accept rematch' : 'Rematch';
    $('rematch-note').textContent = theirs ? `${players[1 - me].name} wants a rematch.` : '';
  }
}

let toastTimer;
function toast(text) {
  $('toast').textContent = text;
  $('toast').classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').classList.remove('show'), 3000);
}

/* ---------- events ---------- */

$('online-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const code = new URLSearchParams(location.search).get('room')?.toUpperCase() || null;
  if (code || sizeOk()) startOnline(code); // joiners use the room's size
});
$('local-form').addEventListener('submit', (e) => { e.preventDefault(); if (sizeOk()) startLocal(); });
document.querySelectorAll('input[name="size"]').forEach((i) => i.addEventListener('change', updateCustom));
$('custom-size').addEventListener('input', updateCustom);
$('new-room').addEventListener('click', () => fail(''));
$('leave').addEventListener('click', () => fail(''));
$('rematch').addEventListener('click', onRematch);
$('copy').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('invite-link').value);
    toast('Invite link copied');
  } catch {
    // Clipboard API needs HTTPS; fall back to selecting the text.
    $('invite-link').select();
    toast('Press and hold, or Ctrl+C, to copy the link');
  }
});
$('share').hidden = !navigator.share;
$('share').addEventListener('click', () => {
  navigator.share({ title: 'Dots and Boxes', url: $('invite-link').value }).catch(() => {});
});

updateCustom(); // the browser may restore the last choice

// A refresh goes straight back into this tab's seat. A reopened invite link
// shows the join screen; the server then restores the old seat if it is free.
goHome();
const invited = new URLSearchParams(location.search).get('room')?.toUpperCase();
if (invited && tab.get(tokenKey(invited))) startOnline(invited);
