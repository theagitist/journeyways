# JOURNEYWAYS. A game about becoming.
### A Collaborative Sandbox Narrative Game Engine

**JOURNEYWAYS** is a digital tabletop experience designed for deep, collaborative storytelling. Unlike traditional board games with rigid win/loss conditions, JOURNEYWAYS focuses on the evolution of characters through a shared journey. Players navigate a modular board, respond to thematic prompts, and document their experiences in a private digital journal.

Based on the physical board game [JOURNEYWAYS](https://www.journeyways.ca); see [board game rules](https://www.journeyways.ca/boardgame) for card types (Green, Black, Red, Blue, Purple) and turn structure.

**Current version:** `v1.0.0-beta.2` (see [VERSION](VERSION)). `v1.0.0-beta.1` was the first beta and the first version in which every move of the board game's rules can be played: blank tiles created by drawing or uploading, sticky-note places, journal entries with drawings, the closing character sheet, and uploaded pictures approved by a person. `v1.0.0-beta.2` makes research rooms playable only while a researcher is present, and is the first public release of the source code.

**Run the app:** Start the HTTP server with `node server.js` (or `npm start`). The Express app is defined in `app.js`; `server.js` creates the HTTP server, attaches Socket.io, runs the scheduled cleanup, and performs the database connection check on startup.

> Played on a computer for now (mouse or trackpad). Players on a phone or a touch-only tablet are warned once per session when they enter the play view; touch support is on the roadmap.

---

## Getting started

You need Node.js 22 or later and PostgreSQL 16 or later.

```sh
npm install
cp .env.example .env            # then fill it in (see the comments in the file)
createdb journeyways
psql -d journeyways -f SCHEMA.sql          # the schema
psql -d journeyways -f data/content.sql    # the cards and tiles
npm run build:css
npm run seed:admin              # creates a verified admin account
npm start                       # http://localhost:1976
```

The integration tests run against a real PostgreSQL database: point `.env` at a database made for testing (never one with real data), then run `npm test`.

In production, run the app behind a reverse proxy that terminates TLS and adds rate limits on the sign-in and room-join paths and on `/socket.io/`. Keep the Content Security Policy in the app (Helmet), not in the proxy.

---

## Technical Stack & Infrastructure

- **Backend:** Node.js >= 22 (Express 5, native `node:` imports, `commonjs` module type).
- **Architecture:** Modularized Express app with a distinct separation between `app.js` (routing/middleware wiring; "traffic controller" only) and `server.js` (process startup, Socket.io attach, cron schedule).
- **Session Management:** Persistent sessions using **`connect-pg-simple`**. Sessions only persist when something actually writes to them (e.g. CSRF token minted lazily on first read).
- **Real-time:** Socket.io 4 for collaborative canvas synchronization. Handshake authenticates via JWT cookie; per-event rate limits cap `join-room` and `start-game` per socket.
- **Localization (i18n):** `i18next` framework supporting English, French, and Spanish. Templates use a `tt(key, fallback)` helper exposed on `res.locals` so missing keys never blank a page.
- **Database:** PostgreSQL 16 or later (relational data + JSONB columns for game states/journals). Single **`SCHEMA.sql`** for new installs; no migrations framework. Pool size 10, with `statement_timeout = 30s` per connection so a slow `SELECT` cannot pin a slot.
- **Email:** Centralized in **`src/utils/mailer.js`** (Nodemailer 8). Verification and password-reset flows use `mailer.sendEmail()`; SMTP config from `process.env`.
- **Security:** **Argon2id** password hashing. **Cloudflare Turnstile** for bot mitigation. **Helmet** with a strict CSP (`base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'none'`, `script-src-attr 'none'` plus per-request nonce). All state-changing routes require a session-bound CSRF token.
- **Frontend:** **Tailwind CSS v4** + DaisyUI compiled locally (no CDN). Fabric.js + jsPDF served from `public/js/vendor/` to honor the `script-src 'self'` policy. `<link>` and `<script>` tags carry an mtime-based `?v=...` cache-bust so rebuilds invalidate browser caches automatically.
- **Graphics Engine:** Fabric.js (object-oriented Canvas engine for the sketchpad).

---

## Design System

The UI follows the JOURNEYWAYS brand spec, shared by the website, the print materials and the videogame.

- **Palette.** Page background `#111827` (gray-900); surfaces `#1f2937` (gray-800); brand accent `#fbbf24` (yellow-400); text white. Card decks use the canonical card colors (black `#6b7280`, blue `#3b82f6`, green `#10b981`, purple `#8b5cf6`, red `#ef4444`); these are content tokens, not chrome, and are not recoloured.
- **Typography.** Inter (300/400/500/600/700) for all UI text. Italianno (400) reserved for the wordmark, atmospheric page titles, and any element rendering ≥ 2.5rem (the Italianno legibility floor). Both fonts are self-hosted under `public/fonts/` as woff2 (latin and latin-ext subsets); no third-party origins.
- **Components.** Project utility classes live in `public/css/main.css` and `src/css/input.css`. Buttons use `.archival-btn` (yellow-on-black). Page H1s on narrative pages (dashboard, profile, auth flows, errors, maintenance, legal) use `.jw-page-title` for an Italianno script header; functional pages keep the H1 in Inter. Form controls have a 2 px white border at rest with `.checkbox-success` / `.checkbox-error` (and `.toggle-*` equivalents) for semantic green or red states; brand yellow is reserved for chrome (links, primary buttons).
- **Landing page.** A parallax watercolor hero with Italianno yellow-400 wordmark and two CTAs ("Begin the Journey" / "Return to Path"). The pillar section reveals on scroll with brand-aligned circular thumbnails.
- **Play view.** No navbar; the table reaches the top of the viewport and shows only the game. All room controls sit in one bar at the bottom: the menu (site-wide navigation) and the Private Journal button at the left, the latest game action in the middle, the Chat button and the list of players at the right. The journal and the chat are see-through panels that rise out of the bar over the table without resizing it. The sketchpad surface keeps a low-saturation cream paper background as an explicit brand-spec exception (§9, journaling surface).

---

## Research & Ethical Considerations

Developed by Adri M. at the **University of British Columbia (UBC)**, the engine reflects core research commitments to inclusive, pluralistic, and private digital spaces:

- **Privacy by Design:** Individual journals are isolated. Narrative data is protected via strict session-based scoping.
- **Gender-Neutral Language:** Paramount to the project's focus on identity, all system messages, alerts, and labels utilize gender-neutral phrasing (e.g., "Te damos la bienvenida" vs. "Bienvenido").
- **Secular & Inclusive:** Avoids religious metaphors or naming conventions in favor of inclusive, pluralistic language.
- **Technological Sovereignty:** A self-hosted stack maintains absolute control over participant data, avoiding third-party "Black Box" analytics.
- **Data Minimization:** The **Inactivity Reaper** ensures PII does not persist beyond its research utility.

---

## Security & Privacy Enforcement

### 1. Hardened CSP & Local Builds
All frontend assets are built and served locally. **Tailwind v4** and **DaisyUI** are compiled at deploy time; Fabric.js and jsPDF live under `public/js/vendor/` rather than a CDN. The CSP enforces this with `script-src 'self' 'nonce-...'` and an integration test asserts no CDN host (e.g. `cdn.jsdelivr.net`) is permitted.

### 2. Verified Access & Anti-Spam
Registration requires **mandatory email authentication** via timed tokens. Sign-up attempts are gated by **Cloudflare Turnstile**. Passwords must meet a 10-character complex policy.

### 3. Auth Hardening
- `JWT_SECRET` is required at module load; there is no fallback string. An unset secret aborts boot.
- Admin routes apply strict `authenticateJWT` (401 on missing/invalid/expired tokens) before `isAdmin`, instead of relying on the optional auth that runs globally.
- Socket.io handshake reads the `token` cookie, verifies the JWT, requires `is_verified`, and attaches `socket.user`. `start-game` additionally checks `socket.user.id === room.created_by`.
- `userModel.findById` is wrapped in a per-process cache (5 min TTL, 10k entry cap) so the global `optionalAuthenticateJWT` does not hit PostgreSQL on every request. Writes invalidate per-id; bulk deletes clear the cache.
- **Constant-time login.** On unknown email the controller still runs `argon2.verify` against a precomputed dummy hash so wall-clock time matches the known-email path. Closes the timing-based account-existence channel.
- **Password reset is end to end.** `/auth/reset-password` follows a POST-redirect-GET pattern: the email link arrives at GET with `?token=`, the handler validates and stashes the token in `req.session.resetToken`, then 302s to a clean URL. The form renders from session, the POST consumes via an atomic conditional UPDATE (matching on id and the token) so concurrent submissions race-safely. The token never appears in form body, browser history (post-redirect), or repeated page loads.
- **Verification consume is atomic.** `userModel.verify` uses the same `UPDATE ... WHERE id = ? AND verification_token = ?` shape so a second-arriving request for the same token cleanly returns null instead of acting on a token a sibling worker already null'd.
- **`/auth/check-availability` is not an enumeration oracle.** Unauthenticated callers receive a uniform `{available: true}` regardless of input; the unique constraint at INSERT time is the actual enforcement, and the registrant sees collisions on form submit. Authenticated callers (admin tooling) still get the truthful answer.
- **JWT cookie SameSite=Strict.** Session cookie stays `Lax` so external entry paths (verify, reset-password link) work, while the JWT only ever travels on same-site navigation.
- **Profile pictures are auth-gated.** `/uploads/profiles/:userId/pfp.png` is a controller route (not `express.static`), gated by `authenticateJWT` plus a self-or-shared-room policy via `roomModel.usersShareRoom(...)`. Returns 404 (not 403) on unauthorised cross-user reads to avoid signalling existence.

### 4. CSRF
Session-bound double-submit tokens via `src/middleware/csrfMiddleware.js`. Every state-changing route (`POST` / `PUT` / `PATCH` / `DELETE`) is gated by `csrfVerify`. The token is exposed as a lazy getter on `res.locals.csrfToken`, so requests that never render a form do not trigger a session INSERT. Multipart upload routes verify after multer so `req.body._csrf` is parsed first.

### 5. Upload Validation
Profile picture uploads pass three gates in sequence: multer's mimetype filter (early reject), an explicit PNG/JPEG/WebP magic-byte check at the controller layer, then Sharp (`failOn: 'error'`) to normalize to a 256x256 PNG and strip EXIF. The magic-byte step keeps malformed payloads out of the libvips parser entirely (defence in depth, since libvips has historically been a CVE target).

### 6. The Inactivity Reaper
A scheduled `node-cron` task runs daily to maintain database hygiene:
- **Pending Purge:** Deletes unverified accounts older than 24 hours.
- **Abandoned Purge:** Deletes verified accounts inactive for >6 months with zero journal entries. Implemented as `NOT EXISTS` rather than `LEFT JOIN + GROUP BY` so the optimiser short-circuits at the first matching journal per user.
- **Soft-delete sweeps (3):** Day-15 midway reminder email, day-27 final-warning email, and the day-30+ hard purge that removes the user row (cascades to rooms + journals), deletes the avatar directory, and sends the completion email. Each sweep is idempotent via `deletion_midway_sent_at` / `deletion_warning_sent_at` flags so cron retries cannot double-send.
- **60s timeout.** `runCleanup` wraps all tasks in a `Promise.race`; a stuck SELECT can no longer pin a pool connection across a missed cron fire.

### 7. Self-Service Account Deletion
Users can delete their own account from `/profile` (Danger zone). The flow opens a 30-day grace window (`users.pending_delete_at`) instead of hard-deleting immediately, so an accidental or hijack-driven delete is reversible:

- **Cascade-aware guard.** Because `rooms.created_by ON DELETE CASCADE` plus `journals.room_id ON DELETE CASCADE` would silently destroy other players' journals in any room the user created, the form blocks scheduling when the user owns rooms with other players' journal entries. They must clean those rooms up themselves first. `userModel.findOwnedRoomsWithOthersJournals` runs the check.
- **Confirmation.** Argon2 password re-prompt + typed-username confirmation. No email round-trip on the initiate path; the password-knowledge bar is the gate.
- **Lifecycle emails (4).** Initiated (immediate), midway (day 15), final warning (day 27), completed (after the reaper purge). The first three carry a single-use cancel token in the URL **fragment** (`#token=...`), mirroring the verification-flow hardening from 0.6.1-alpha so the token never reaches nginx access logs.
- **Reversal points.** Login on a pending account routes to `/auth/pending-deletion` (no JWT issued) where the user can cancel; clicking any cancel link in the four emails opens a CSP-nonced fragment stub that POSTs the token; admins can cancel or force-delete from `/admin/pending-deletions`.
- **Audit log.** `account_deletion_initiated`, `account_deletion_cancelled`, and `account_deletion_purged` lines emit `event_id` (UUID) + `user_id` only: no email, username, IP, or User-Agent. Logs rotate after 14 days, so the audit trail is bounded for right-to-be-forgotten while still answering disputes for recent events.

### 8. Consent Capture and Versioning
Each acceptance of the Terms of Service and Privacy Policy is persisted with the policy version current at acceptance time, so the project can demonstrate what a participant agreed to and when (GDPR Art. 7 demonstrability, TCPS 2 informed consent):

- **Append-only audit log.** `consent_events` stores one row per `(user, policy, acceptance)`: `policy` (`tos` / `privacy`), `version` (a `YYYY-MM-DD` string from `src/config/policyVersions.js`), `accepted_at`, and client `ip`. Two rows are written on registration; rows live for the account lifetime and are removed by the `user_id ON DELETE CASCADE`.
- **Versioned policies.** `/terms` and `/privacy` display the current version and effective date. Bumping a policy is a one-line edit in `src/config/policyVersions.js`, committed alongside the text change.
- **Re-acceptance gate.** The `requireCurrentConsent` middleware compares each authenticated request against the current versions; a user whose latest accepted version is stale is redirected to `/auth/reaffirm-consent`, where accepting writes new rows. Anonymous traffic and the legal/auth pages are exempt.

### 9. Administrative Tier (System Oversight)
A restricted **Admin Dashboard** (`/admin/dashboard`) provides system-level oversight: paginated user list (100 per page), role toggling, resend verification email, bulk **Purge Unverified** (unverified non-admin users only; current user and admins are never deleted), delete player, **Pending Deletions** tab for the soft-delete oversight (cancel or force-delete with the same cleanup helpers as the reaper), and **System** governance toggles. Access is gated by `authenticateJWT + isAdmin`. Success and error feedback use `req.flash` and localized keys (`admin.purge_success`, `admin.verify_sent`, etc.).

### 10. Rate Limiting
Run the app behind a reverse proxy with its own rate limits (see Getting started). The application-layer limiter (`src/middleware/rateLimit.js`) tops out at 10k entries with oldest-half eviction so a wide-net attacker cannot grow the in-memory map without bound. The Socket.io per-event limiter (`src/socket/roomHandler.js`) is **keyed on `socket.user.id`** rather than on the socket itself, so opening N sockets does not multiply the per-user budget.

---

## Performance & Caching

- **In-process user cache** on `userModel.findById` (5 min TTL, 10k entry cap, base-line writes invalidate). Removes the per-request DB hit from `optionalAuthenticateJWT`.
- **pg pool** sets `statement_timeout = 30000` so a slow `SELECT` cannot pin one of the 10 connections indefinitely. Use `db.query(text, params)` with positional `$1,$2` placeholders; `LIMIT $1 OFFSET $2` is fine (unlike the old mysql2 prepared-statement restriction, validated inline integers are no longer required for pagination).
- **Avatar existence check** is async (`fs.promises.access`) with a per-process Set cache, so the auth middleware never blocks the event loop on the hot path.
- **Static assets** are served by `express.static` with `maxAge: '1h'` for `/public` and `5m` for `/uploads/profiles`. Stylesheet and `room-client.js` links carry an mtime-based `?v=...` token (`app.locals.cssBust` / `jsBust`) so a build refresh propagates to all browsers automatically.
- **Lazy CSRF** keeps the sessions table from growing on bot/static traffic that never reads the token.
- **Indexes in `SCHEMA.sql`:** `users(is_verified, created_at)` for the reaper, `users(last_login)`, `users(created_at)` for admin pagination, `users(LOWER(email))` for case-insensitive lookups, `journals(room_id)` for the rooms-with-stats join, `journals(updated_at)` for the dashboard "my rooms" sort, `rooms(last_activity)` for the admin rooms list, `rooms(created_by)` for the deletion cascade, `consent_events(user_id, policy, accepted_at)` for the per-request consent-version lookup, and `sessions(expire)` (auto-created by `connect-pg-simple` on the `sessions` table) so its periodic cleanup is index-driven instead of a full scan.
- **Partial indexes** keep the rare-value indexes small: `users(role) WHERE role <> 'user'` (admins), `users(pending_delete_at) WHERE pending_delete_at IS NOT NULL` (accounts mid-deletion), and `users(verification_token)` / `users(deletion_cancel_token)` each `WHERE ... IS NOT NULL` (the email-link lookups), so a token click is an index probe rather than a full scan.
- **Rate limiter** in `src/middleware/rateLimit.js` is in-memory per process with a 10k-entry hard cap. Move it to a shared store (Redis) before running more than one process.
- **Graceful shutdown.** `server.js` owns the SIGTERM/SIGINT path: drain HTTP via `server.close()`, close Socket.io, then `db.closePool()`, then exit. A 10s watchdog forces exit if any step hangs. Restarts no longer drop in-flight requests.

---

## CLI & Development Commands

The engine provides a suite of interactive CLI tools for database maintenance, user management, and rapid development.

### 🚀 Production & Development
* **`npm start`** Starts the production environment. Runs `server.js` to initialize the HTTP server, Socket.io, and the scheduled cleanup tasks.
* **`npm run dev:css`** **Tailwind Watcher:** Automatically recompiles your CSS on every save.

### 🧪 Testing & Maintenance
* **`npm test`** Runs the full Vitest suite (e.g. `npx vitest run tests/style/tokens.test.js` for the design-tokens audit). The mailer is suppressed under Vitest, so the suite never sends real email.
* **`npm run build:css`** Compiles `src/css/input.css` to `public/css/style.css` (Tailwind v4 + DaisyUI). Use **`npm run watch:css`** or **`npm run dev:css`** for live recompilation.
* **`npm run reaper:run`** Manually triggers the **Inactivity Reaper** to purge abandoned data and maintain database hygiene.
* **`npm run purge:unverified`** **CLI:** Purges unverified accounts (see also Admin Dashboard **Purge Unverified** for bulk delete from the UI).
* **`npm run logs:purge`** Removes `logs/*.log` (and flushes PM2's logs if you run the app under PM2).

### 🛡️ Administrative & User Management
* **`npm run verify:user`** **Interactive CLI:** Lists unverified users and allows manual verification by number or batch.
* **`npm run verify:user -- [email]`** Verifies a specific account by email.
* **`npm run seed:admin`** **Interactive CLI:** Provisions a verified System Admin account.
* **`npm run email:test`** Sends a test email via the centralized mailer (e.g. `node bin/test-email.js you@example.com`).

---

## Project Layout

- `app.js` / `server.js`: Express factory and process entry: `app.js` wires routes and middleware only; `server.js` starts the HTTP server, Socket.io and the scheduled tasks.
- `src/config/`: validateEnv, logger (Winston + daily rotate), session, security (Helmet + CSP), i18n.
- `src/controllers/`: auth, admin, journal, room, system, user, email, legal.
- `src/middleware/`: authMiddleware (with shared `_loadUserFromToken`), adminMiddleware, csrfMiddleware, errorMiddleware, languageMiddleware, localeMiddleware, maintenanceMiddleware, rateLimit, turnstileMiddleware, fileservice.
- `src/models/`: userModel (with cache), roomModel, cardModel, systemModel.
- `src/socket/`: handshake `authMiddleware` + room handlers (`join-room`, `start-game`).
- `src/utils/`: url helpers (`getLocalizedUrl`), `parseJsonColumn`, mailer, avatarGenerator, statusChecker, CLI scripts (verifyUser, purgeUnverified, seedAdmin, etc.).
- `views/`: EJS. `room.ejs` is the play view; `partials/csrf.ejs`, `partials/navbar.ejs`, `partials/footer.ejs`, `partials/head.ejs`, `partials/foot.ejs` are shared.
- `public/`: static assets. `js/vendor/` holds Fabric.js + jsPDF as local copies (see `public/js/vendor/README.md`).
- `data/content.sql`: the game content (cards and tiles) for a new database.
- `tests/`: Vitest. `unit/` for non-DB tests, `integration/` for tests that hit a real PostgreSQL.

---

## Contributing

This public repository receives one snapshot per release; day-to-day development happens elsewhere. Issues and pull requests are welcome, but a pull request cannot be merged here directly: an accepted change is applied by hand and arrives with the next release. See [CONTRIBUTING.md](CONTRIBUTING.md).

---

## License

The code is licensed under the **GNU Affero General Public License, version 3 or later** ([LICENSE](LICENSE)): anyone may use, study, change and share it, and anyone who runs a modified version for others, including over a network, must offer them its source code under the same license.

The game's content (artwork, card and tile text) is licensed under **CC BY-NC 4.0**: attribution required, non-commercial use only ([LICENSE-CONTENT.md](LICENSE-CONTENT.md)). Fonts and vendored libraries keep their own licenses.
