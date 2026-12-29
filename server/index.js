// Entry point: `npm start`.
import { createServer, init } from './app.js';
import { closeDb } from './db.js';
import { startScheduler, stopScheduler } from './automation/scheduler.js';

init();

const port = Number(process.env.PORT) || 3000;
const host = process.env.HOST || '127.0.0.1';
const server = createServer();

server.on('error', err => {
  if (err.code === 'EADDRINUSE') console.error(`Port ${port} is already in use. Start with PORT=3001 npm start`);
  else console.error(err);
  process.exit(1);
});

server.listen(port, host, () => {
  console.log(`\n  BizPilot is running at http://${host === '0.0.0.0' ? 'localhost' : host}:${port}\n`);
  startScheduler();
});

function shutdown() {
  stopScheduler();
  server.close(() => {
    closeDb();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 3000).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
