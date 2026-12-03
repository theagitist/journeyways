/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Admin guard: allows only authenticated users with role === 'admin'.
 * Expects req.user to be set (e.g. by authenticateJWT). Does not perform JWT auth itself.
 * Uses gender-neutral language for all user-facing messages.
 *
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 * @param {import('express').NextFunction} next
 */
function isAdmin(req, res, next) {
  if (!req.user) {
    return res.redirect('/auth/login');
  }
  if (req.user.role !== 'admin') {
    if (req.session) {
      req.session.flashError = 'Área de acceso restringido.';
    }
    return res.redirect('/auth/dashboard');
  }
  next();
}

module.exports = { isAdmin };
