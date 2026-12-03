/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Security middleware: Helmet with defaults + explicit CSP overrides for
 * Cloudflare Turnstile, Cloudflare Insights, and Google Fonts. `useDefaults:
 * true` on CSP adds base-uri 'self', form-action 'self', frame-ancestors
 * 'none' (from frameguard), object-src 'none', and script-src-attr 'none'.
 */
const helmet = require('helmet');

const securityMiddleware = helmet({
  frameguard: { action: 'deny' },
  crossOriginEmbedderPolicy: false,
  contentSecurityPolicy: {
    useDefaults: true,
    directives: {
      'default-src': ["'self'"],
      'script-src': [
        (req, res) => `'nonce-${res.locals.nonce}'`,
        "'self'",
        'https://challenges.cloudflare.com',
      ],
      'script-src-attr': ["'none'"],
      // Style policy is split (CSP3): <style> blocks must carry the per-request
      // nonce (or come from same-origin / Google Fonts), while inline style="..."
      // attributes still need 'unsafe-inline'. Attribute-level styles can't run
      // scripts or load fonts/URLs the way <style> blocks can, so this keeps
      // the dangerous surface (CSS injection that exfiltrates data, e.g. via
      // input:focus { background: url(?key=) }) closed without a sweep through
      // every legacy style="..." in the templates.
      'style-src': [
        (req, res) => `'nonce-${res.locals.nonce}'`,
        "'self'",
      ],
      'style-src-attr': ["'unsafe-inline'"],
      'img-src': ["'self'", 'data:'],
      'frame-src': ["'self'", 'https://challenges.cloudflare.com'],
      'frame-ancestors': ["'none'"],
      'connect-src': ["'self'", 'https://challenges.cloudflare.com'],
      // Inter is fully self-hosted under public/fonts/. Dropping the Google
      // Fonts allowlist tightens the policy: a CSS-injection attack that
      // tries to load a remote stylesheet/font for exfiltration has no
      // permitted external host.
      'font-src': ["'self'"],
      'object-src': ["'none'"],
      'base-uri': ["'self'"],
      'form-action': ["'self'"],
      'upgrade-insecure-requests': [],
    },
  },
});

module.exports = { securityMiddleware };
