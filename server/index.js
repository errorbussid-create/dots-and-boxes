import { createApp } from './app.js';

try {
  process.loadEnvFile(); // optional .env in the working directory
} catch (err) {
  if (err.code !== 'ENOENT') throw err;
}

function positive(name, fallback) {
  const value = Number(process.env[name] || fallback);
  if (!Number.isFinite(value) || value <= 0) throw new Error(`${name} must be a positive number`);
  return value;
}

const port = positive('PORT', 3000);
const host = process.env.HOST || '0.0.0.0';

const app = createApp({
  allowedOrigins: (process.env.ALLOWED_ORIGINS || '')
    .split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean),
  maxRooms: positive('MAX_ROOMS', 500),
  ttlMs: positive('ROOM_TTL_MINUTES', 60) * 60_000,
});

app.server.listen(port, host, () => {
  console.log(`Dots and Boxes running at http://localhost:${port}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => app.close().then(() => process.exit(0)));
}
