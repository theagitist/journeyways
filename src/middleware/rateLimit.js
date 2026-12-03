/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * In-memory rate limiter to protect auth endpoints (e.g. login) from brute-force.
 * Tracks attempts per client IP in a sliding window.
 *
 * @param {Object} options
 * @param {number} options.windowMs - Window length in milliseconds
 * @param {number} options.max - Max requests per window per IP
 * @returns {Function} Express middleware
 */
// Hard cap on the in-memory store so a wide-net abuser (e.g. spoofed X-Fwd
// headers from many subnets) can't grow this Map without bound. When the cap
// is hit we evict the oldest 50% by reset time. Long-term, when this app
// runs under PM2 cluster mode, replace with a Redis-backed limiter so all
// workers share state.
const MAX_STORE_SIZE = 10_000;

function rateLimit({ windowMs, max }) {
  const store = new Map();

  function prune() {
    const now = Date.now();
    for (const [key, entry] of store.entries()) {
      if (now >= entry.resetAt) store.delete(key);
    }
  }

  function enforceCap() {
    if (store.size <= MAX_STORE_SIZE) return;
    // Sort entries by resetAt ascending and drop the half closest to expiring;
    // those would have been pruned soonest anyway. O(n log n) but only fires
    // under sustained abuse where some loss of fidelity is acceptable.
    const sorted = Array.from(store.entries()).sort((a, b) => a[1].resetAt - b[1].resetAt);
    const dropCount = Math.floor(sorted.length / 2);
    for (let i = 0; i < dropCount; i++) {
      store.delete(sorted[i][0]);
    }
  }

  // Proactively drop expired entries every 5 minutes so low-traffic instances
  // don't linger on stale keys. .unref() lets the process exit during tests.
  if (process.env.NODE_ENV !== 'test') {
    setInterval(prune, 5 * 60 * 1000).unref();
  }

  /**
   * @param {import('express').Request} req
   * @param {import('express').Response} res
   * @param {import('express').NextFunction} next
   */
  return function (req, res, next) {
    // With app.set('trust proxy', 1), req.ip reflects X-Forwarded-For's client IP.
    const ip = req.ip || 'unknown';
    const now = Date.now();
    let entry = store.get(ip);

    if (!entry || now >= entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
      store.set(ip, entry);
    }

    entry.count += 1;

    if (entry.count > max) {
      if (store.size > 1000) prune();
      enforceCap();
      const retryAfterSec = Math.ceil((entry.resetAt - now) / 1000);
      res.set('Retry-After', String(retryAfterSec));
      return res.status(429).json({
        error: 'Too many attempts. Please try again later.',
        retryAfter: retryAfterSec,
      });
    }

    if (store.size > 1000) prune();
    enforceCap();
    next();
  };
}

module.exports = { rateLimit };
