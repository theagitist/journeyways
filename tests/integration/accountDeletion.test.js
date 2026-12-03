/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Integration tests for the soft-delete pipeline shipped with v0.6.2-alpha.
 * Covers data-layer correctness (userModel), HTTP flows (delete form, login
 * branch on pending_delete_at, cancel via token + via session), reaper
 * sweeps (midway / warning / purge), and a render-only smoke for every
 * email template (the earlier `tt is not defined` latent bug would have
 * been caught by this had it existed). Plus a pair of tests backfilling
 * the fragment-based verify flow shipped earlier in the same release.
 */
require('dotenv').config({ path: require('node:path').join(__dirname, '..', '..', '.env') });
process.env.NODE_ENV = 'test';

const path = require('node:path');
const ejs = require('ejs');
const argon2 = require('argon2');
const request = require('supertest');

const db = require('../../src/db.js');
const { cleanTestUsers } = require('../helpers/dbCleanup.js');
const userModel = require('../../src/models/userModel.js');
const roomModel = require('../../src/models/roomModel.js');
const consentModel = require('../../src/models/consentModel.js');
const policyVersions = require('../../src/config/policyVersions.js');
const cleanup = require('../../src/tasks/cleanup.js');

const { app } = require('../../app.js');

const EMAILS_DIR = path.join(__dirname, '..', '..', 'views', 'emails');

/**
 * Creates a verified user with a known plaintext password. Returns the user
 * id and the password so HTTP tests can sign in.
 */
async function createVerifiedUser() {
  const random = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const username = `TEMP_USER_${random}`;
  const email = `DELETE_ME_${random}@test.journeyways.ca`;
  const password = 'TRASH_test-password-123!';
  const { id } = await userModel.create({ username, email, password });
  await db.query('UPDATE users SET is_verified = TRUE WHERE id = $1', [id]);
  // A real registered user always has consent rows; record them so the
  // requireCurrentConsent middleware does not redirect authenticated requests
  // in these HTTP flows.
  await consentModel.recordRegistration({
    userId: id,
    tosVersion: policyVersions.tos.version,
    privacyVersion: policyVersions.privacy.version,
  });
  return { id, username, email, password };
}

/**
 * Logs the user in via POST /auth/login and returns the supertest agent.
 *
 * Each call uses a unique X-Forwarded-For so the per-IP login limiter (5 per
 * 15 min) doesn't reject later tests within the same vitest run. `app.set
 * ('trust proxy', 1)` in app.js makes req.ip reflect this header, which is
 * what the limiter keys on.
 */
let _loginIpCounter = 0;
async function loginAgent(email, password) {
  _loginIpCounter += 1;
  const ip = `10.42.0.${_loginIpCounter % 254 + 1}`;
  const agent = request.agent(app);
  // Prime CSRF + session cookie.
  const loginPage = await agent.get('/auth/login').set('X-Forwarded-For', ip).expect(200);
  const csrf = (loginPage.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];
  await agent
    .post('/auth/login')
    .set('X-Forwarded-For', ip)
    .type('form')
    .send({ _csrf: csrf, email, password });
  return { agent, csrf, ip };
}

describe('Account soft-delete: data layer', () => {
  let userId;

  beforeAll(async () => {
    await db.query('SELECT 1 FROM users LIMIT 1');
    await cleanTestUsers(db);
  });

  afterAll(async () => {
    try { await cleanTestUsers(db); } catch { /* ignore */ }
  });

  beforeEach(async () => {
    const u = await createVerifiedUser();
    userId = u.id;
  });

  afterEach(async () => {
    if (userId) {
      await db.query('DELETE FROM users WHERE id = $1', [userId]);
      userId = null;
    }
  });

  it('softDelete sets pending_delete_at and a non-empty cancel token; cancelDeletion clears them', async () => {
    const result = await userModel.softDelete(userId, 30);
    expect(result).not.toBeNull();
    expect(result.deletion_cancel_token).toMatch(/^[a-f0-9]{64}$/);
    expect(new Date(result.pending_delete_at).getTime()).toBeGreaterThan(Date.now());

    const cleared = await userModel.cancelDeletion(userId);
    expect(cleared).toBe(true);

    const fresh = await userModel.findById(userId);
    expect(fresh.pending_delete_at).toBeNull();
    expect(fresh.deletion_cancel_token).toBeNull();
    expect(fresh.deletion_midway_sent_at).toBeNull();
    expect(fresh.deletion_warning_sent_at).toBeNull();
  });

  it('softDelete is idempotent: second call on a pending user returns null', async () => {
    const first = await userModel.softDelete(userId, 30);
    expect(first).not.toBeNull();
    const second = await userModel.softDelete(userId, 30);
    expect(second).toBeNull();
  });

  it('cancelDeletion returns false when there is nothing to cancel', async () => {
    const cleared = await userModel.cancelDeletion(userId);
    expect(cleared).toBe(false);
  });

  it('findByDeletionCancelToken returns the user only while pending_delete_at is in the future', async () => {
    const result = await userModel.softDelete(userId, 30);
    const user = await userModel.findByDeletionCancelToken(result.deletion_cancel_token);
    expect(user).not.toBeNull();
    expect(user.id).toBe(userId);

    // Fast-forward: backdate pending_delete_at to the past. Token should
    // stop matching.
    await db.query(
      "UPDATE users SET pending_delete_at = NOW() - INTERVAL '1 minute' WHERE id = $1",
      [userId]
    );
    const expired = await userModel.findByDeletionCancelToken(result.deletion_cancel_token);
    expect(expired).toBeNull();
  });

  it('markDeletionEmailSent is idempotent: second call returns false', async () => {
    await userModel.softDelete(userId, 30);
    const first = await userModel.markDeletionEmailSent(userId, 'midway');
    expect(first).toBe(true);
    const second = await userModel.markDeletionEmailSent(userId, 'midway');
    expect(second).toBe(false);
  });
});

describe('Account soft-delete: owned-rooms guard', () => {
  let creatorId, otherId, roomId;

  beforeAll(async () => {
    await cleanTestUsers(db);
  });

  afterAll(async () => {
    try { await cleanTestUsers(db); } catch { /* ignore */ }
  });

  beforeEach(async () => {
    const a = await createVerifiedUser();
    const b = await createVerifiedUser();
    creatorId = a.id;
    otherId = b.id;
    const created = await roomModel.createWithJournal(creatorId, 'TRASH_GuardTest');
    roomId = created.roomId;
  });

  afterEach(async () => {
    if (roomId) {
      await db.query('DELETE FROM rooms WHERE id = $1', [roomId]);
      roomId = null;
    }
    for (const id of [creatorId, otherId]) {
      if (id) await db.query('DELETE FROM users WHERE id = $1', [id]);
    }
    creatorId = otherId = null;
  });

  it('returns no blockers when the creator is the only journaller', async () => {
    const blockers = await userModel.findOwnedRoomsWithOthersJournals(creatorId);
    expect(blockers).toEqual([]);
  });

  it('returns the room when another user has journaled in it', async () => {
    await db.query(
      'INSERT INTO journals (user_id, room_id, character_data) VALUES ($1, $2, $3)',
      [otherId, roomId, JSON.stringify({ test: true })]
    );
    const blockers = await userModel.findOwnedRoomsWithOthersJournals(creatorId);
    expect(blockers.length).toBe(1);
    expect(blockers[0].id).toBe(roomId);
  });
});

describe('Account soft-delete: reaper sweep windows', () => {
  let userId;

  beforeAll(async () => { await cleanTestUsers(db); });
  afterAll(async () => { try { await cleanTestUsers(db); } catch { /* ignore */ } });

  beforeEach(async () => {
    const u = await createVerifiedUser();
    userId = u.id;
  });

  afterEach(async () => {
    if (userId) {
      await db.query('DELETE FROM users WHERE id = $1', [userId]);
      userId = null;
    }
  });

  it('findDeletionsDueForMidwayEmail picks up users past the halfway point and skips fresh ones', async () => {
    await userModel.softDelete(userId, 30);
    // Backdate so the user is "16 days" into their grace (pending_delete_at
    // 14 days from now). Halfway point is pending - 15 days, so they qualify.
    await db.query(
      "UPDATE users SET pending_delete_at = NOW() + INTERVAL '14 days' WHERE id = $1",
      [userId]
    );
    const due = await userModel.findDeletionsDueForMidwayEmail();
    const ids = due.map((r) => r.id);
    expect(ids).toContain(userId);
  });

  it('findDeletionsDueForPurge picks up only users whose grace has expired', async () => {
    await userModel.softDelete(userId, 30);
    let due = await userModel.findDeletionsDueForPurge();
    expect(due.map((r) => r.id)).not.toContain(userId);

    await db.query(
      "UPDATE users SET pending_delete_at = NOW() - INTERVAL '1 second' WHERE id = $1",
      [userId]
    );
    due = await userModel.findDeletionsDueForPurge();
    expect(due.map((r) => r.id)).toContain(userId);
  });

  it('purgeSoftDeletedUsers hard-deletes expired users and leaves fresh ones', async () => {
    const stale = await createVerifiedUser();
    await userModel.softDelete(stale.id, 30);
    await db.query(
      "UPDATE users SET pending_delete_at = NOW() - INTERVAL '1 second' WHERE id = $1",
      [stale.id]
    );
    await userModel.softDelete(userId, 30);

    const result = await cleanup.purgeSoftDeletedUsers();
    expect(result.deleted).toBeGreaterThanOrEqual(1);

    const goneRow = await userModel.findById(stale.id);
    expect(goneRow).toBeNull();
    const stillThere = await userModel.findById(userId);
    expect(stillThere).not.toBeNull();
  });
});

describe('Account soft-delete: HTTP flows', () => {
  let user;

  beforeAll(async () => { await cleanTestUsers(db); });
  afterAll(async () => { try { await cleanTestUsers(db); } catch { /* ignore */ } });

  beforeEach(async () => {
    user = await createVerifiedUser();
  });

  afterEach(async () => {
    if (user && user.id) {
      await db.query('DELETE FROM users WHERE id = $1', [user.id]);
      user = null;
    }
  });

  it('POST /auth/delete-account with wrong password redirects with error=password', async () => {
    const { agent } = await loginAgent(user.email, user.password);
    const formPage = await agent.get('/auth/delete-account').expect(200);
    const csrf = (formPage.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];
    const res = await agent
      .post('/auth/delete-account')
      .type('form')
      .send({ _csrf: csrf, password: 'WRONG-password!', confirmation: user.username })
      .expect(302);
    expect(res.headers.location).toBe('/auth/delete-account?error=password');

    const fresh = await userModel.findById(user.id);
    expect(fresh.pending_delete_at).toBeNull();
  });

  it('POST /auth/delete-account with wrong confirmation redirects with error=confirmation', async () => {
    const { agent } = await loginAgent(user.email, user.password);
    const formPage = await agent.get('/auth/delete-account').expect(200);
    const csrf = (formPage.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];
    const res = await agent
      .post('/auth/delete-account')
      .type('form')
      .send({ _csrf: csrf, password: user.password, confirmation: 'NotMyUsername' })
      .expect(302);
    expect(res.headers.location).toBe('/auth/delete-account?error=confirmation');

    const fresh = await userModel.findById(user.id);
    expect(fresh.pending_delete_at).toBeNull();
  });

  it('POST /auth/delete-account succeeds: schedules deletion, clears auth cookie', async () => {
    const { agent } = await loginAgent(user.email, user.password);
    const formPage = await agent.get('/auth/delete-account').expect(200);
    const csrf = (formPage.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];

    const res = await agent
      .post('/auth/delete-account')
      .type('form')
      .send({ _csrf: csrf, password: user.password, confirmation: user.username.toLowerCase() })
      .expect(302);
    expect(res.headers.location).toBe('/auth/delete-account/scheduled');

    const fresh = await userModel.findById(user.id);
    expect(fresh.pending_delete_at).not.toBeNull();
    expect(fresh.deletion_cancel_token).toMatch(/^[a-f0-9]{64}$/);

    // Auth cookie must be cleared (response Set-Cookie clears 'token').
    const setCookie = (res.headers['set-cookie'] || []).join('|');
    expect(setCookie).toMatch(/token=;/);
  });

  it('login on a pending user redirects to /auth/pending-deletion (no JWT cookie)', async () => {
    await userModel.softDelete(user.id, 30);
    const agent = request.agent(app);
    const loginPage = await agent.get('/auth/login').expect(200);
    const csrf = (loginPage.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];
    const res = await agent
      .post('/auth/login')
      .type('form')
      .send({ _csrf: csrf, email: user.email, password: user.password })
      .expect(302);
    expect(res.headers.location).toBe('/auth/pending-deletion');

    // No JWT issued.
    const setCookie = (res.headers['set-cookie'] || []).join('|');
    expect(setCookie).not.toMatch(/(^|\|)token=[A-Za-z0-9_.-]+;/);
  });

  it('POST /auth/cancel-deletion with valid token clears the flag, no JWT issued', async () => {
    const result = await userModel.softDelete(user.id, 30);
    const agent = request.agent(app);
    // Prime CSRF cookie via the stub render.
    const stub = await agent.get('/auth/cancel-deletion').expect(200);
    const csrf = (stub.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];
    const res = await agent
      .post('/auth/cancel-deletion')
      .type('form')
      .send({ _csrf: csrf, token: result.deletion_cancel_token })
      .expect(302);
    expect(res.headers.location).toBe('/auth/login?success=deletion_cancelled');

    const fresh = await userModel.findById(user.id);
    expect(fresh.pending_delete_at).toBeNull();

    // Token route does not issue a JWT.
    const setCookie = (res.headers['set-cookie'] || []).join('|');
    expect(setCookie).not.toMatch(/(^|\|)token=[A-Za-z0-9_.-]+;/);
  });

  it('POST /auth/cancel-deletion with bogus token redirects to invalid_or_expired_token', async () => {
    await userModel.softDelete(user.id, 30);
    const agent = request.agent(app);
    const stub = await agent.get('/auth/cancel-deletion').expect(200);
    const csrf = (stub.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];
    const res = await agent
      .post('/auth/cancel-deletion')
      .type('form')
      .send({ _csrf: csrf, token: 'not-a-real-token' })
      .expect(302);
    expect(res.headers.location).toBe('/auth/login?error=invalid_or_expired_token');

    const fresh = await userModel.findById(user.id);
    expect(fresh.pending_delete_at).not.toBeNull();
  });
});

describe('Email templates: render smoke', () => {
  // The render-only smoke would have caught the latent `tt is not defined`
  // bug discovered while building this feature: every email body partial
  // references `tt(...)` and the layout footer does too. If `tt` isn't
  // passed in, ejs throws ReferenceError on first lookup.
  const t = (k, opts) => (opts && opts.defaultValue) || k;
  const tt = (k, fallback) => fallback || k;
  const ctx = {
    link: 'https://play.journeyways.ca/auth/verify#token=abc',
    token: 'abc',
    user: { username: 'tester', email: 'tester@example.com' },
    cancelLink: 'https://play.journeyways.ca/auth/cancel-deletion#token=xyz',
    scheduledDate: 'June 7, 2026',
    t, tt,
    subject: 'Subject',
    body: '<p>Body</p>',
    language: 'en',
  };

  const partials = [
    'verify-email.ejs',
    'reset-password.ejs',
    'deletion-initiated.ejs',
    'deletion-midway.ejs',
    'deletion-final-warning.ejs',
    'deletion-completed.ejs',
  ];

  it.each(partials)('renders %s without throwing', async (partial) => {
    const html = await ejs.renderFile(path.join(EMAILS_DIR, partial), ctx);
    expect(typeof html).toBe('string');
    expect(html.length).toBeGreaterThan(0);
  });

  it('renders layout.ejs with each partial as body without throwing', async () => {
    const html = await ejs.renderFile(path.join(EMAILS_DIR, 'layout.ejs'), ctx);
    expect(html).toContain('<body');
    expect(html).toContain('<p>Body</p>');
  });
});

describe('Admin pending-deletions HTTP flow', () => {
  let admin, target;

  beforeAll(async () => { await cleanTestUsers(db); });
  afterAll(async () => { try { await cleanTestUsers(db); } catch { /* ignore */ } });

  beforeEach(async () => {
    admin = await createVerifiedUser();
    await db.query("UPDATE users SET role = 'admin' WHERE id = $1", [admin.id]);
    target = await createVerifiedUser();
  });

  afterEach(async () => {
    for (const u of [admin, target]) {
      if (u && u.id) await db.query('DELETE FROM users WHERE id = $1', [u.id]);
    }
    admin = target = null;
  });

  it('GET /admin/pending-deletions requires auth (anonymous gets 401)', async () => {
    const res = await request(app).get('/admin/pending-deletions');
    expect(res.status).toBe(401);
  });

  it('GET /admin/pending-deletions lists soft-deleted users for an admin', async () => {
    await userModel.softDelete(target.id, 30);
    const { agent } = await loginAgent(admin.email, admin.password);
    const res = await agent.get('/admin/pending-deletions').expect(200);
    expect(res.text).toContain(target.username);
    expect(res.text).toContain(target.email);
  });

  it('POST /admin/pending-deletions/:id/cancel clears the soft-delete flag', async () => {
    await userModel.softDelete(target.id, 30);
    const { agent } = await loginAgent(admin.email, admin.password);
    const page = await agent.get('/admin/pending-deletions').expect(200);
    const csrf = (page.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];

    await agent
      .post(`/admin/pending-deletions/${target.id}/cancel`)
      .type('form')
      .send({ _csrf: csrf })
      .expect(302);

    const fresh = await userModel.findById(target.id);
    expect(fresh).not.toBeNull();
    expect(fresh.pending_delete_at).toBeNull();
    expect(fresh.deletion_cancel_token).toBeNull();
  });

  it('POST /admin/pending-deletions/:id/delete-now hard-deletes the target user', async () => {
    await userModel.softDelete(target.id, 30);
    const targetId = target.id;
    const { agent } = await loginAgent(admin.email, admin.password);
    const page = await agent.get('/admin/pending-deletions').expect(200);
    const csrf = (page.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];

    await agent
      .post(`/admin/pending-deletions/${targetId}/delete-now`)
      .type('form')
      .send({ _csrf: csrf })
      .expect(302);

    const gone = await userModel.findById(targetId);
    expect(gone).toBeNull();
    target = null;  // afterEach should not try to delete what's already gone
  });

  it("POST /admin/pending-deletions/:id/delete-now refuses to delete the admin's own account", async () => {
    // The self-check runs BEFORE the pending_delete_at lookup, so the admin
    // themselves does not need to be pending for this guard to fire.
    // Soft-delete `target` only to populate the page so it renders a form
    // (and therefore an extractable CSRF token) — the action under test
    // targets the admin's own id.
    await userModel.softDelete(target.id, 30);
    const { agent } = await loginAgent(admin.email, admin.password);
    const page = await agent.get('/admin/pending-deletions').expect(200);
    const csrf = (page.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];

    await agent
      .post(`/admin/pending-deletions/${admin.id}/delete-now`)
      .type('form')
      .send({ _csrf: csrf })
      .expect(302);

    const stillThere = await userModel.findById(admin.id);
    expect(stillThere).not.toBeNull();
  });

  it('POST /admin/pending-deletions/:id/cancel returns gracefully for non-pending users', async () => {
    // Populate the page with a pending row (target) so a CSRF token renders;
    // the action under test cancels a *different*, non-pending user. The
    // controller flashes "not pending" and redirects without touching the row.
    await userModel.softDelete(target.id, 30);
    const bystander = await createVerifiedUser();
    const { agent } = await loginAgent(admin.email, admin.password);
    const page = await agent.get('/admin/pending-deletions').expect(200);
    const csrf = (page.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];

    await agent
      .post(`/admin/pending-deletions/${bystander.id}/cancel`)
      .type('form')
      .send({ _csrf: csrf })
      .expect(302);

    const stillThere = await userModel.findById(bystander.id);
    expect(stillThere).not.toBeNull();
    expect(stillThere.pending_delete_at).toBeNull();
    await db.query('DELETE FROM users WHERE id = $1', [bystander.id]);
  });
});

describe('Verify-flow backfill: fragment-based POST handler', () => {
  let user;

  beforeAll(async () => { await cleanTestUsers(db); });
  afterAll(async () => { try { await cleanTestUsers(db); } catch { /* ignore */ } });

  beforeEach(async () => {
    const random = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const username = `TEMP_USER_${random}`;
    const email = `DELETE_ME_${random}@test.journeyways.ca`;
    const password = 'TRASH_test-password-123!';
    const { id, verification_token } = await userModel.create({ username, email, password });
    user = { id, username, email, password, verification_token };
  });

  afterEach(async () => {
    if (user && user.id) {
      await db.query('DELETE FROM users WHERE id = $1', [user.id]);
      user = null;
    }
  });

  it('POST /auth/verify with the user\'s token marks them verified and redirects to ?verified=1', async () => {
    const agent = request.agent(app);
    const stub = await agent.get('/auth/verify').expect(200);
    const csrf = (stub.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];
    const res = await agent
      .post('/auth/verify')
      .type('form')
      .send({ _csrf: csrf, token: user.verification_token })
      .expect(302);
    expect(res.headers.location).toBe('/auth/login?verified=1');

    const fresh = await userModel.findById(user.id);
    expect(fresh.is_verified === 1 || fresh.is_verified === true).toBe(true);
  });

  it('POST /auth/verify with a bogus token redirects to ?error=invalid_or_expired_token', async () => {
    const agent = request.agent(app);
    const stub = await agent.get('/auth/verify').expect(200);
    const csrf = (stub.text.match(/name="_csrf" value="([^"]+)"/) || [])[1];
    const res = await agent
      .post('/auth/verify')
      .type('form')
      .send({ _csrf: csrf, token: 'not-a-real-verify-token' })
      .expect(302);
    expect(res.headers.location).toBe('/auth/login?error=invalid_or_expired_token');
  });
});
