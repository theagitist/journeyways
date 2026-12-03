/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * The single source for account-input validation: username length bounds, the
 * email shape, and the password policy. Shared by the public register flow
 * (authController), the admin create-user form (adminController), room
 * invitations (invitationController), and the CLI (bin/manage-users.js) so the
 * rules can never drift apart between surfaces.
 */
const USERNAME_MIN = 2;
const USERNAME_MAX = 50;
const PASSWORD_MIN = 10;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Must have uppercase, lowercase, digit, and symbol; min 10 chars. */
const PASSWORD_POLICY = /^(?=.*\d)(?=.*[a-z])(?=.*[A-Z])(?=.*[\W_]).{10,}$/;

function meetsPasswordPolicy(pwd) {
  return typeof pwd === 'string' && PASSWORD_POLICY.test(pwd);
}

function isValidEmail(email) {
  return typeof email === 'string' && EMAIL_REGEX.test(email.trim());
}

function isValidUsername(username) {
  const s = typeof username === 'string' ? username.trim() : '';
  return s.length >= USERNAME_MIN && s.length <= USERNAME_MAX;
}

module.exports = {
  USERNAME_MIN,
  USERNAME_MAX,
  PASSWORD_MIN,
  EMAIL_REGEX,
  PASSWORD_POLICY,
  meetsPasswordPolicy,
  isValidEmail,
  isValidUsername,
};
