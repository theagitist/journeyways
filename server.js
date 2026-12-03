/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * HTTP server entry: creates server, Socket.io, runs listen and startup checks.
 * For tests, require app.js directly; do not run this file.
 */
require('dotenv').config({ quiet: true });
const { validateEnv } = require('./src/config/validateEnv.js');
validateEnv();

const http = require('node:http');
const { app, safeMode } = require('./app.js');
const { logger } = require('./src/config/logger.js');
const { APP_VERSION } = require('./src/utils/version.js');
const { Server } = require('socket.io');

// Last-resort safety nets: an unhandled rejection from a Socket.io handler or
// a stray Promise inside a setInterval/setTimeout shouldn't silently kill the
// process. Log the cause; for uncaught exceptions, exit so PM2 can restart
// from a known-good state (process memory may be corrupt after one).
process.on('unhandledRejection', (reason) => {
  const err = reason instanceof Error ? reason : new Error(String(reason));
  logger.error('Unhandled promise rejection', { message: err.message, stack: err.stack });
});
process.on('uncaughtException', (err) => {
  logger.error('Uncaught exception', { message: err.message, stack: err.stack });
  process.exit(1);
});

const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: process.env.APP_URL || 'https://play.journeyways.ca',
    credentials: true,
  },
});
// Expose io to HTTP controllers (e.g. researcher tag changes broadcast a
// presence-role-changed event) via req.app.get('io').
app.set('io', io);

const PORT = parseInt(process.env.PORT || '1976', 10);

async function startServer() {
  const { i18nPromise } = require('./src/config/i18n.js');
  const db = require('./src/db.js');

  await i18nPromise;

  try {
    await db.init();
  } catch (err) {
    logger.error('Database init failed', { message: err.message, stack: err.stack });
    process.exit(1);
  }

  if (safeMode) {
    logger.warn('JOURNEYWAYS Engine started in SAFE MODE (Diagnostic only).');
    // Even in Safe Mode, refuse Socket.io upgrades cleanly instead of letting
    // them stall on a 400. Clients see one diagnostic frame and get
    // disconnected, which is friendlier than a hung handshake.
    io.on('connection', (socket) => {
      try {
        socket.emit('error', { message: 'Service in diagnostic mode' });
      } catch {
        // ignore
      }
      socket.disconnect(true);
    });
    server.listen(PORT, '127.0.0.1', () => {
      logger.info(`JOURNEYWAYS Engine v${APP_VERSION} listening on port ${PORT}`);
    });
    registerShutdown();
    return;
  }

  const { socketAuth } = require('./src/socket/authMiddleware.js');
  io.use(socketAuth);
  const { attachRoomHandlers } = require('./src/socket/roomHandler.js');
  attachRoomHandlers(io);
  const { scheduleCleanup } = require('./src/tasks/cleanup.js');
  scheduleCleanup();

  if (process.env.TURNSTILE_SITE_KEY) {
    logger.info('TURNSTILE_SITE_KEY: configured');
  } else {
    logger.warn('TURNSTILE_SITE_KEY: not set (Turnstile widget will not appear)');
  }

  // connect-pg-simple owns the session table now: it auto-creates and indexes
  // its own `session` table, so no bootstrap check is needed here.

  server.listen(PORT, '127.0.0.1', () => {
    logger.info(`JOURNEYWAYS Engine v${APP_VERSION} listening on port ${PORT}`);
    logger.info('JOURNEYWAYS Engine started in Full Mode.');
  });
  registerShutdown();
}

/**
 * Wires SIGTERM / SIGINT to a graceful drain: stop accepting new HTTP
 * connections, close Socket.io, close the MySQL pool, then exit. A 10s
 * watchdog forces exit if any step hangs (e.g. a stuck websocket).
 */
let shuttingDown = false;
function registerShutdown() {
  async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`Received ${signal}. Draining...`);
    const watchdog = setTimeout(() => {
      logger.error('Graceful shutdown watchdog tripped; forcing exit.');
      process.exit(1);
    }, 10_000);
    try {
      await new Promise((resolve) => server.close(() => resolve()));
      io.close();
      const db = require('./src/db.js');
      if (typeof db.closePool === 'function') {
        await db.closePool();
      }
      clearTimeout(watchdog);
      logger.info('Shutdown complete.');
      process.exit(0);
    } catch (err) {
      logger.error('Error during shutdown', { message: err.message, stack: err.stack });
      clearTimeout(watchdog);
      process.exit(1);
    }
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

if (process.env.NODE_ENV !== 'test') {
  startServer().catch((err) => {
    logger.error('Startup failed', { message: err.message, stack: err.stack });
    process.exit(1);
  });
}

module.exports = { server, io };
