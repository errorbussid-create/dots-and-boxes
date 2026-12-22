# Dots & Boxes

Two-player Dots and Boxes in the browser: online with an invite link, or both players on one device.

## Stack

Node.js with one dependency ([`ws`](https://github.com/websockets/ws)) and plain HTML, CSS and JavaScript.
There is no build step, one process serves both the page and the WebSocket, and the rules
(`public/game.js`) are a single module used by the server (online) and the browser (local mode).

## Run locally

Needs Node.js 22 or newer.

```bash
npm install
cp .env.example .env   # optional
npm start              # http://localhost:3000
npm test               # rules and server tests
```

`npm run dev` restarts the server when a file changes.

**Try online play on one computer:** create a room, then open the invite link in another window.
**From a phone on the same Wi-Fi:** open `http://<your-computer's-LAN-IP>:3000`, and create the room
from that address too, so the invite link doesn't say `localhost`.

## How to play

Pick a 3×3 to 6×6 board, or **Custom** for any size from 2×2 to 10×10 boxes.

Players take turns drawing a line between two neighbouring dots. Drawing the fourth side of a box
claims it and grants another turn. When every box is claimed, the higher score wins. A rematch needs
both players to accept, and the other player moves first.

## Configuration

All optional. See `.env.example`.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | Listening port |
| `HOST` | `0.0.0.0` | Listening interface |
| `ALLOWED_ORIGINS` | same host | Origins allowed to open a WebSocket |
| `MAX_ROOMS` | `500` | Cap on rooms in memory |
| `ROOM_TTL_MINUTES` | `60` | How long an empty room is kept |

## Deploy

The app needs a host that runs a long-lived Node process and supports WebSockets. Static hosting and
short-lived serverless functions won't work. Run **exactly one instance**, because rooms live in that
process's memory. `GET /healthz` is the health check.

### Render

One click: [Deploy to Render](https://render.com/deploy?repo=https://github.com/errorbussid-create/dots-and-boxes)
(uses `render.yaml`: free plan, Singapore region). Or set it up by hand:

1. Push this folder to a Git repository.
2. In Render, choose **New > Web Service** and select the repository.
3. Runtime: Node. Build command: `npm ci`. Start command: `npm start`. Health check path: `/healthz`.
4. Keep one instance. Set `ALLOWED_ORIGINS` to the service URL if you use a custom proxy.

On the free plan the service sleeps after 15 minutes without traffic and takes about a minute to wake,
and all rooms are lost when it sleeps or restarts ([Render docs](https://render.com/docs/free)).

### Docker

```bash
docker build -t dots-and-boxes .
docker run -p 3000:3000 --restart unless-stopped dots-and-boxes
```

### Your own server

Run `npm ci --omit=dev && npm start` under a process manager, behind a reverse proxy that provides HTTPS.
For nginx:

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_read_timeout 60s;
}
```

Use HTTPS in production: the page switches to `wss://` by itself, and the Copy and Share buttons need it.

## How it works

- **Authority:** the client sends only intentions (`create`, `join`, `move`, `rematch`). The server checks
  turn, bounds, round and whether the line is free, then sends the full state to both players.
- **Reconnect:** each seat has a secret token. A refresh rejoins automatically. After closing the tab,
  open the invite link in the same browser and press **Join game**. The client retries with backoff and
  the server pings every 15 seconds to spot dead connections.
- **Input limits:** 2 KB messages, 60 messages per 10 seconds per connection, names trimmed to 20
  characters, origin checks, and a fixed list of served files.

## Limitations

- Rooms are not saved: restarting or redeploying the server ends all games.
- There are no accounts. A player who clears browser data or switches device can't recover their seat.
- One instance only. Scaling out would need shared storage and pub/sub such as Redis.
- Room creation is not limited per IP address. Add that at the proxy for a busy public site.

## Layout

```
public/   index.html, styles.css, client.js, board.js, game.js (shared rules)
server/   index.js (config), app.js (HTTP + WebSocket), rooms.js (rooms and seats)
test/     game.test.js, server.test.js
```
