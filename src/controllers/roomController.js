/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Room controller: renders room view, creates rooms, joins rooms.
 */
const roomModel = require('../models/roomModel.js');
const researcherModel = require('../models/researcherModel.js');
const invitationModel = require('../models/invitationModel.js');
const demographicCatalog = require('../config/demographicCatalog.js');
const policyVersions = require('../config/policyVersions.js');
const { AppError } = require('../utils/appError.js');

/**
 * Builds the view-model for a research room's demographic questions: catalog
 * entries (with their i18n keys and options) plus custom free-text questions.
 * The consent view localizes catalog labels via t() and renders custom labels
 * literally. Returns [] when the room asks nothing.
 * @param {object|null} config - room.demographic_questions
 */
function buildQuestionViewModel(config) {
  if (!config) return [];
  const enabled = Array.isArray(config.catalog) ? config.catalog : [];
  const custom = Array.isArray(config.custom) ? config.custom : [];
  const out = [];
  for (const key of enabled) {
    const entry = demographicCatalog.catalogEntry(key);
    if (entry) out.push({ ...entry, kind: 'catalog', field: `demo_${key}` });
  }
  for (const q of custom) {
    out.push({
      kind: 'custom',
      key: `custom_${q.id}`,
      label: q.label,
      help: q.help || null,
      type: 'text',
      field: `demo_custom_${q.id}`,
    });
  }
  return out;
}

/**
 * Parses an optional datetime-local value ("YYYY-MM-DDTHH:MM") from the create
 * form into a PostgreSQL TIMESTAMP string ("YYYY-MM-DD HH:MM:SS"), or null when
 * blank or unparseable. Stored and compared as server local time.
 * @param {string|undefined} raw
 * @returns {string|null}
 */
function parseAvailableAt(raw) {
  if (typeof raw !== 'string') return null;
  const v = raw.trim();
  if (!v) return null;
  // Accept "YYYY-MM-DDTHH:MM" or "YYYY-MM-DDTHH:MM:SS"; reject anything else.
  const m = v.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  const [, y, mo, d, h, mi, s] = m;
  return `${y}-${mo}-${d} ${h}:${mi}:${s || '00'}`;
}

/**
 * Whether a room is open to join now. A room with no available_at is always
 * open; otherwise it opens once available_at has passed (server local time).
 * @param {{ available_at?: string|Date|null }} room
 * @returns {boolean}
 */
function isRoomOpen(room) {
  if (!room || !room.available_at) return true;
  const opensAt = new Date(room.available_at).getTime();
  if (Number.isNaN(opensAt)) return true; // unparseable -> do not lock people out
  return opensAt <= Date.now();
}

/**
 * Collects demographic answers from the consent POST body against the room's
 * configured question set. Unknown fields are ignored; values are trimmed and
 * length-limited. Empty answers are dropped (every question is optional).
 * @param {object} body - req.body
 * @param {object|null} config - room.demographic_questions
 * @returns {{ answers: Array<{ key: string, kind: string, value: string, label?: string }> }}
 */
function collectDemographicAnswers(body, config) {
  const questions = buildQuestionViewModel(config);
  const answers = [];
  for (const q of questions) {
    const raw = body ? body[q.field] : undefined;
    const value = typeof raw === 'string' ? raw.trim() : '';
    if (!value) continue;
    if (q.kind === 'catalog') {
      answers.push({ key: q.key, kind: 'catalog', value: value.slice(0, 300) });
    } else {
      answers.push({ key: q.key, kind: 'custom', label: q.label, value: value.slice(0, 1000) });
    }
  }
  return { answers };
}

/**
 * Reads the signed research consent form from the join POST body. The signature
 * is the typed name plus the four required boxes (19 or older, taking part and
 * audio, other players, anonymised quotation). Returns the record stored on the
 * journal, or null when any required part is missing.
 * @param {object} body - req.body
 * @returns {{ version: string, name: string, age19: true, photo: boolean|null, summary: boolean|null, email: string|null, at: string }|null}
 */
function readResearchConsent(body) {
  const ticked = (k) => body?.[k] === '1' || body?.[k] === 'on';
  const yesNo = (k) => (body?.[k] === 'yes' ? true : body?.[k] === 'no' ? false : null);
  const name = typeof body?.consent_name === 'string' ? body.consent_name.trim().slice(0, 120) : '';
  if (!name || !ticked('consent_age19') || !ticked('consent_take_part')
    || !ticked('consent_others') || !ticked('consent_quotes')) {
    return null;
  }
  const summary = yesNo('consent_summary');
  const email = summary && typeof body?.consent_summary_email === 'string'
    ? body.consent_summary_email.trim().slice(0, 254) : '';
  return {
    version: policyVersions.researchConsent.version,
    name,
    age19: true,
    photo: yesNo('consent_photo'),
    summary,
    email: email || null,
    at: new Date().toISOString(),
  };
}

/**
 * Renders the room view. Fetches room by room_code and user's journal.
 * Requires req.user (authenticateJWT).
 * @param {import('express').Request} req - params: { roomCode }, req.user from authenticateJWT
 * @param {import('express').Response} res
 */
async function renderRoom(req, res) {
  const { roomCode } = req.params;
  if (!roomCode || !req.user) {
    throw new AppError('Room code and authentication required', 400, { key: 'errors.room_required' });
  }

  const room = await roomModel.findByRoomCode(roomCode);
  if (!room) {
    throw new AppError('Room not found', 404, { key: 'errors.room_not_found' });
  }

  const journal = await roomModel.findJournalByUserAndRoom(req.user.id, room.id);

  // Whether this viewer may reach the room's research surface (participant list,
  // reading, demographics, tagging): a researcher of this research room or a
  // global admin. Drives the in-room "Research" entry and the tagging controls.
  const isCreator = room.created_by === req.user.id;
  const viewerIsResearcher =
    room.purpose === 'research' &&
    (req.user.role === 'admin' || isCreator || (journal && journal.room_role === 'researcher'));

  res.render('room', { room, journal, user: req.user, viewerIsResearcher });
}

/**
 * POST /rooms/create - Creates a room and redirects to /play/CODE.
 * @param {import('express').Request} req - body: { roomName }, req.user from authenticateJWT
 * @param {import('express').Response} res
 */
async function createRoom(req, res) {
  const roomName = (req.body?.roomName || '').trim();
  if (!roomName || roomName.length < 1) {
    return res.redirect('/auth/dashboard?error=room_name_required');
  }
  if (roomName.length > 100) {
    return res.redirect('/auth/dashboard?error=room_name_too_long');
  }

  // Anything that isn't an explicit 'research' choice falls back to the safe
  // default: an open-play room implies no consent to research use.
  const purpose = req.body?.purpose === 'research' ? 'research' : 'open_play';
  // Optional scheduled opening; blank or invalid means open immediately.
  const availableAt = parseAvailableAt(req.body?.available_at);

  // Optional per-table Countdown (black) card count; blank means all. The table
  // seeder clamps to the deck's real total, so a loose bound here is fine.
  let blackCount = null;
  const rawBlack = req.body?.black_count;
  if (rawBlack !== undefined && String(rawBlack).trim() !== '') {
    const n = parseInt(rawBlack, 10);
    if (Number.isFinite(n)) blackCount = Math.max(0, Math.min(999, n));
  }

  // Optional: which Black card ends the game (blank = the fifth). Clamped to
  // the deck by the table seeder too.
  const rawEnd = parseInt(req.body?.countdown_end, 10);
  const countdownEnd = Number.isFinite(rawEnd) ? Math.max(1, Math.min(999, rawEnd)) : null;

  const { room_code } = await roomModel.createWithJournal(req.user.id, roomName, { purpose, availableAt, blackCount, countdownEnd });
  res.redirect(`/play/${room_code}`);
}

/**
 * POST /rooms/join - Joins a room by code, creates journal if needed, redirects to /play/CODE.
 * @param {import('express').Request} req - body: { roomCode }, req.user from authenticateJWT
 * @param {import('express').Response} res
 */
async function joinRoom(req, res) {
  const roomCode = (req.body?.roomCode || '').trim().toUpperCase();
  if (!roomCode) {
    return res.redirect('/auth/dashboard?error=room_code_required');
  }

  const room = await roomModel.findByRoomCode(roomCode);
  if (!room) {
    return res.redirect('/auth/dashboard?error=room_not_found');
  }

  // Research rooms require explicit, informed consent at join time, because
  // content created in them is research data. The owner is the researcher; an
  // existing member signed on their first join. Everyone else reads the full
  // consent form and signs it (required boxes + typed name) before a journal
  // (= membership) is created. The signed record is stored on that journal.
  const alreadyMember = await roomModel.findJournalByUserAndRoom(req.user.id, room.id);
  const isOwner = room.created_by === req.user.id;
  // An explicit email invitation pre-authorizes the person, so it also lets them
  // past the scheduled-opening gate below.
  const invited = await invitationModel.isInvited(room.id, req.user.email);

  // Scheduled opening: nobody new may join before available_at. Existing members
  // (including the creator, who joined at creation) and invited people can enter.
  if (!alreadyMember && !isOwner && !invited && !isRoomOpen(room)) {
    return res.redirect('/auth/dashboard?error=room_not_available');
  }

  const mustSign = room.purpose === 'research' && !alreadyMember && !isOwner;
  const submitted = req.body?.research_consent === '1' || req.body?.research_consent === 'on';
  const researchConsent = mustSign && submitted ? readResearchConsent(req.body) : null;
  const consentGiven = !!researchConsent;
  if (mustSign && !consentGiven) {
    // Name the room's researchers so the joiner can decide whether they trust
    // them before consenting; show any configured demographic questions.
    const researchers = await researcherModel.listResearchers(room.id);
    return res.status(submitted ? 400 : 200).render('room_research_consent', {
      roomCode: room.room_code,
      roomName: room.room_name,
      researchers,
      questions: buildQuestionViewModel(room.demographic_questions),
      consentVersion: policyVersions.researchConsent.version,
      consentError: submitted, // submitted, but a required box or the name is missing
      signedName: typeof req.body?.consent_name === 'string' ? req.body.consent_name.trim().slice(0, 120) : '',
    });
  }

  // Only a fresh, consenting join to a research room records demographics.
  const demographicAnswers =
    room.purpose === 'research' && consentGiven && !alreadyMember && !isOwner
      ? collectDemographicAnswers(req.body, room.demographic_questions)
      : null;

  const result = await roomModel.joinRoom(req.user.id, roomCode, demographicAnswers, researchConsent);
  if (!result) {
    return res.redirect('/auth/dashboard?error=room_not_found');
  }

  // A fresh join consumes any pending invitation for this person and room
  // (no-op when there was none).
  if (!alreadyMember) {
    await invitationModel.markAccepted(room.id, req.user.email, req.user.id);
  }

  res.redirect(`/play/${result.room_code}`);
}

module.exports = {
  renderRoom,
  createRoom,
  joinRoom,
  // Exported for reuse (invitations, tests) and unit coverage.
  parseAvailableAt,
  isRoomOpen,
  buildQuestionViewModel,
};
