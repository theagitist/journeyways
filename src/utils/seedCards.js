/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Card importer/seeder. Reads the canonical board game card deck from
 * `original_assets/boardgame/cards/Cards.docx` and populates `card_types` and
 * `cards`. The document is a print sheet: some cards are printed many times
 * (e.g. Movement has 3 designs printed 6x = 18 physical cards). The digital
 * deck stores one row per unique design with a `duplicates` count recording the
 * extra printed copies.
 *
 *   node src/utils/seedCards.js            # seed only if cards is empty
 *   node src/utils/seedCards.js --reimport # wipe cards and re-import (dev only)
 *
 * Title/content are stored as i18n keys (cards.<type>_<NN>.title/.content); the
 * English text is written into src/locales/en/translation.json. fr/es inherit
 * via fallbackLng. Quote authors (blue/Reflection cards) are parsed out of the
 * quote tail into author_name; the illustrator is seeded as "Adri M." on every
 * card but hidden (show_illustrator = 0).
 */
const path = require('node:path');
const fs = require('node:fs');
const sharp = require('sharp');
const { execFileSync } = require('node:child_process');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });
const db = require('../db.js');

// Refuse to mutate production unless explicitly forced.
if (process.env.NODE_ENV === 'production' && process.env.SEED_FORCE !== '1') {
  console.error('Refusing to run seed:cards with NODE_ENV=production. Set SEED_FORCE=1 to override.');
  process.exit(1);
}

// The source card document (not part of this repository; the card text ships in
// src/locales/ and the art in public/img/cards/). Set CARDS_DOCX to its path.
const DOCX = process.env.CARDS_DOCX
  || path.join(__dirname, '..', '..', 'source-art', 'cards', 'Cards.docx');

// Decks keyed by the Word section name (a distinctive sz-200 run). Colour is the
// canonical content token; code_letter builds the card number.
const DECKS = [
  { name: 'Encounters',    colour: 'red',    type_name: 'Encounter',  letter: 'R', theme: '#ef4444' },
  { name: 'Movement',      colour: 'green',  type_name: 'Movement',   letter: 'G', theme: '#10b981' },
  { name: 'Reflections',   colour: 'blue',   type_name: 'Reflection', letter: 'B', theme: '#3b82f6' },
  { name: 'Countdown',     colour: 'black',  type_name: 'Countdown',  letter: 'K', theme: '#6b7280' },
  { name: 'Group actions', colour: 'purple', type_name: 'Group',      letter: 'P', theme: '#8b5cf6' },
];
const TYPE_SLUG = { Encounter: 'encounter', Movement: 'movement', Reflection: 'reflection', Countdown: 'countdown', Group: 'group' };

// Corrections for typos in the source document, applied to titles/prompts before
// dedup (so e.g. the "stor ies" typo no longer splits a Group card into two).
// Each fix is listed in the project's card text corrections record.
const TYPO_FIXES = [
  ['stor ies', 'stories'],
  ['eachother', 'each other'],
  ['What ist it', 'What is it'],
  ['To you wear it? Do you kep it?', 'Do you wear it? Do you keep it?'],
  ['Your hear a voice', 'You hear a voice'],
  // 2026-10-19 text review.
  [', Our animal', ', our animal'],
  ['youtake', 'you take'],
  ['Covetuous', 'Covetous'],
  ['less- what’s the word?', 'less… what’s the word?'],
  ['looking up to me- who', 'looking up to me, who'],
  ['as a person- that', 'as a person, that'],
  ['to their own’s', 'to their own'],
];
// Quote authors whose names the docx title-casing gets wrong (by card number).
const AUTHOR_FIXES = { B24: 'k.d. lang', B26: 'bell hooks', B27: 'Felix Gonzalez-Torres' };
function fixText(s) {
  let out = s || '';
  for (const [a, b] of TYPO_FIXES) out = out.split(a).join(b);
  return out;
}

// Art files (public/img/cards) in Word image order: image1 -> SLUGS[0] ... image34 -> SLUGS[33].
const SLUGS = ['wind', 'mirror', 'map', 'remembrance', 'shimmer', 'voice', 'left-behind', 'memory', 'reshape', 'clothing', 'steps', 'explanations', 'contradiction', 'cloud', 'expectations', 'someone-else', 'performance', 'costume', 'invisible', 'mirror-2', 'voice-2', 'box', 'shapeshifter', 'shadow', 'companion', 'echo', 'song', 'reminiscence', 'remember', 'share', 'encounter', 'contact', 'commune', 'regroup'];

const ILLUSTRATOR = 'Adri M.';

function decode(s) {
  return s
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&#8217;|&#x2019;/g, '’').replace(/&#8216;/g, '‘')
    .replace(/&#8220;/g, '“').replace(/&#8221;/g, '”').replace(/&#8212;/g, '—');
}
function titleCase(s) {
  return s.toLowerCase().replace(/\b([a-z])/g, (m, c) => c.toUpperCase());
}

/** Read one entry out of the .docx (a zip) without a zip dependency. */
function readDocxEntry(entry) {
  return execFileSync('unzip', ['-p', DOCX, entry], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

// --- Artwork pipeline --------------------------------------------------------
// The card faces are embedded in the docx at 2304x1792 (word/media/imageN.jpg,
// in SLUGS order); the deck backs come from the website's design splatters. Both
// are emitted at responsive sizes so the browser is never handed a master-sized
// asset for a thumbnail. Variants are derived by a naming convention the gallery
// and API rely on (see cardController.faceVariants / backVariants):
//   <slug>-400.webp  small   - gallery thumbnail + dashboard background
//   <slug>.webp      medium  - default display (stored as image_path)
//   <slug>-full.webp master  - top resolution, high quality (lightbox / print / API)
const ART_OUT = path.join(__dirname, '..', '..', 'public', 'img', 'cards');
const BACK_SRC = process.env.CARD_BACK_SRC || path.join(__dirname, '..', '..', 'source-art', 'card-backs');
// Faces are landscape: size by width, keep aspect (cards render object-contain).
const FACE_VARIANTS = [
  { suffix: '-400',  width: 400,  quality: 74 },
  { suffix: '',      width: 1000, quality: 82 },
  { suffix: '-full', width: 2304, quality: 92, master: true },
];
// Backs are poker 5:7: crop to that ratio from the taller source splatter.
const BACK_VARIANTS = [
  { suffix: '-300',  w: 300,  h: 420,  quality: 76 },
  { suffix: '',      w: 600,  h: 840,  quality: 84 },
  { suffix: '-full', w: 1400, h: 1960, quality: 90, master: true },
];
// Deck colour -> back source splatter, and -> back slug.
const BACK_SOURCE = { red: 'bg-red', green: 'bg-green', blue: 'bg-blue', black: 'bg-black', purple: 'bg-purple' };

/** Emit the three webp sizes for every card face from the docx media. */
async function generateFaces() {
  fs.mkdirSync(ART_OUT, { recursive: true });
  let made = 0;
  for (let n = 1; n <= SLUGS.length; n += 1) {
    const slug = SLUGS[n - 1];
    let buf;
    try { buf = execFileSync('unzip', ['-p', DOCX, `word/media/image${n}.jpg`], { maxBuffer: 64 * 1024 * 1024 }); }
    catch { console.warn(`  ! missing docx media image${n}.jpg for ${slug}`); continue; }
    for (const v of FACE_VARIANTS) {
      await sharp(buf).resize({ width: v.width, withoutEnlargement: !!v.master }).webp({ quality: v.quality })
        .toFile(path.join(ART_OUT, slug + v.suffix + '.webp'));
    }
    made += 1;
  }
  console.log(`Generated ${made} card faces x ${FACE_VARIANTS.length} sizes.`);
}

/** Emit the three webp sizes for every deck back from the design splatters. */
async function generateBacks() {
  const dir = path.join(ART_OUT, 'backs');
  fs.mkdirSync(dir, { recursive: true });
  let made = 0;
  for (const d of DECKS) {
    const slug = TYPE_SLUG[d.type_name];
    const srcName = BACK_SOURCE[d.colour];
    const src = path.join(BACK_SRC, srcName + '.webp');
    if (!fs.existsSync(src)) { console.warn(`  ! missing back source ${src}`); continue; }
    for (const v of BACK_VARIANTS) {
      await sharp(src).resize(v.w, v.h, { fit: 'cover', position: 'center', withoutEnlargement: !!v.master })
        .webp({ quality: v.quality }).toFile(path.join(dir, `back-${slug}${v.suffix}.webp`));
    }
    made += 1;
  }
  console.log(`Generated ${made} deck backs x ${BACK_VARIANTS.length} sizes.`);
}

/** Parse the docx into ordered card cells tagged with their deck. */
function parseCards() {
  const xml = readDocxEntry('word/document.xml');
  const rels = readDocxEntry('word/_rels/document.xml.rels');
  const relMap = {};
  rels.replace(/Id="(rId\d+)"[^>]*?Target="media\/(image\d+\.jpg)"/g, (m, id, img) => { relMap[id] = img; return m; });

  // Deck-name run offsets define which deck each later cell belongs to.
  const decks = DECKS.map((d) => ({ ...d, off: xml.indexOf('>' + d.name + '<') })).sort((a, b) => a.off - b.off);
  const deckAt = (off) => { let cur = null; for (const d of decks) { if (d.off >= 0 && d.off <= off) cur = d; } return cur; };

  const parseCell = (inner) => {
    const runRe = /<w:r\b[^>]*>([\s\S]*?)<\/w:r>/g;
    let m, title = '', body = '', img = null;
    while ((m = runRe.exec(inner))) {
      const r = m[1];
      const font = (r.match(/w:ascii="([^"]*)"/) || [])[1] || '';
      const size = parseInt((r.match(/<w:sz w:val="(\d+)"/) || [])[1] || '0', 10);
      const blip = (r.match(/r:embed="(rId\d+)"/) || [])[1];
      let text = '';
      r.replace(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g, (mm, t) => { text += t; return mm; });
      text = decode(text);
      if (blip) { img = relMap[blip] || null; continue; }
      if (!text.trim()) continue;
      if (font === 'Dream Big' && size > 0 && size < 100) title += text; // card title (drop caps concatenate)
      else body += (body && !/\s$/.test(body) ? ' ' : '') + text;
    }
    body = body.replace(/\s+([,.;:?!’])/g, '$1').replace(/\s{2,}/g, ' ').trim();
    return { title: title.trim(), body };
    // (img captured below; returned via closure variable)
  };

  // Walk cells in document order.
  const cells = [];
  const cellRe = /<w:tc>([\s\S]*?)<\/w:tc>/g;
  let m;
  while ((m = cellRe.exec(xml))) {
    const off = m.index;
    const deck = deckAt(off);
    if (!deck) continue;
    // parseCell needs to also surface the image; re-run a light image scan here.
    const inner = m[1];
    const parsed = parseCell(inner);
    const blip = (inner.match(/r:embed="(rId\d+)"/) || [])[1];
    const imgFile = blip ? (relMap[blip] || null) : null;
    if (!parsed.title && !parsed.body && !imgFile) continue; // spacer
    if ((parsed.title === 'x' && parsed.body === 'x')) continue; // template placeholder
    cells.push({ deck, title: fixText(parsed.title), body: fixText(parsed.body), imgFile });
  }
  return cells;
}

/** Extract a trailing "- AUTHOR -" from a quote body. */
function extractAuthor(body) {
  const m = body.match(/^([\s\S]*?)\s*[-–—]\s*([A-Z][A-Z.'’\s]*[A-Z.])\s*[-–—]?\s*$/);
  if (m) return { quote: m[1].trim().replace(/\s+([,.;:?!’])/g, '$1'), author: titleCase(m[2].trim().replace(/\s+/g, ' ')) };
  return { quote: body, author: null };
}

/** Build the final unique card rows with duplicates counts. */
function buildRows(cells) {
  const groups = new Map(); // key -> { cell, count }
  for (const c of cells) {
    const key = c.deck.colour + '|' + c.title.toLowerCase() + '|' + c.body.toLowerCase();
    if (groups.has(key)) groups.get(key).count++;
    else groups.set(key, { cell: c, count: 1 });
  }
  const perDeckIdx = {};
  const rows = [];
  for (const { cell, count } of groups.values()) {
    const d = cell.deck;
    perDeckIdx[d.letter] = (perDeckIdx[d.letter] || 0) + 1;
    const idx = perDeckIdx[d.letter];
    const isBlue = d.colour === 'blue';
    let title = cell.title;
    let content = cell.body;
    let author = null;
    if (isBlue) { const e = extractAuthor(cell.body); content = e.quote; author = e.author; }
    const slugKey = TYPE_SLUG[d.type_name] + '_' + String(idx).padStart(2, '0');
    const imgNum = cell.imgFile ? parseInt(cell.imgFile.match(/\d+/)[0], 10) : null;
    const image_path = imgNum && SLUGS[imgNum - 1] ? '/img/cards/' + SLUGS[imgNum - 1] + '.webp' : null;
    rows.push({
      type_name: d.type_name,
      card_number: d.letter + idx,
      titleKey: 'cards.' + slugKey + '.title',
      contentKey: 'cards.' + slugKey + '.content',
      titleText: title,
      contentText: content,
      image_path,
      // Print count from the source sheet when the design repeats; 0 when unique.
      copies: count > 1 ? count : 0,
      author_name: author,
      show_author: isBlue ? true : false,
      illustrator_name: ILLUSTRATOR,
      show_illustrator: false,
    });
  }
  return rows;
}

/** Merge generated card text into en/translation.json (preserving everything else). */
function writeI18n(rows) {
  const p = path.join(__dirname, '..', 'locales', 'en', 'translation.json');
  const data = JSON.parse(fs.readFileSync(p, 'utf8'));
  // The importer fully owns the cards namespace; rebuild it so renamed/removed
  // cards (e.g. the Time -> Countdown rename, or a merged duplicate) do not leave
  // orphaned keys behind.
  data.cards = {};
  for (const r of rows) {
    const slug = r.titleKey.replace(/^cards\./, '').replace(/\.title$/, '');
    data.cards[slug] = { title: r.titleText || '', content: r.contentText || '' };
  }
  fs.writeFileSync(p, JSON.stringify(data, null, 2) + '\n');
  console.log(`Wrote ${rows.length} card entries to en/translation.json`);
}

// --- v2 deck redesign (2026-10-06) -----------------------------------------
// Applied to the docx-parsed rows so it survives a re-import. Concepts and text
// are human-authored (approved as final 2026-10-06). New cards are text-only for now (no
// face art yet; the renderer shows art-less non-blue cards as text cards). es/fr
// are not written here and fall back to English until human-translated (card
// content is translated by people, not machine; ROADMAP §10).
function mkCard(type_name, number, slug, title, content, copies) {
  return {
    type_name,
    card_number: number,
    titleKey: 'cards.' + slug + '.title',
    contentKey: 'cards.' + slug + '.content',
    titleText: title,
    contentText: content,
    image_path: null,
    copies: copies || 0,
    author_name: null,
    show_author: false,
    illustrator_name: ILLUSTRATOR,
    show_illustrator: false,
  };
}

// New designs appended per deck after the existing (docx) numbering.
const ADDITIONS = [
  // Movement (green): G1 Reminiscence retired; these are G4.. (G2 New ground, G3 Share kept).
  mkCard('Movement', 'G4',  'movement_04', 'Drawn back', 'You can move back to a tile that still means something to you. If you do, say why you returned.'),
  mkCard('Movement', 'G5',  'movement_05', 'Root', 'You can stay where you are this turn, if you like. Name what keeps you here.', 3),
  mkCard('Movement', 'G6',  'movement_06', 'Brink', 'You can move to a tile on the outer edge of the map, where open grid lies beyond. Why this edge, and not the others?'),
  mkCard('Movement', 'G7',  'movement_07', 'Homecoming', 'Go back to the first tile. Who else is here?'),
  mkCard('Movement', 'G8',  'movement_08', 'Part ways', 'You can move at least one tile away from every other player.'),
  mkCard('Movement', 'G9',  'movement_09', 'Leap', 'You can move two tiles in a straight line, in one go.'),
  mkCard('Movement', 'G10', 'movement_10', 'Momentum', 'Keep this card. For your next two turns, you move in the same direction.'),
  mkCard('Movement', 'G11', 'movement_11', 'Wander', 'Keep this card. Until your next Black card, you can avoid tiles you have already visited.'),
  mkCard('Movement', 'G12', 'movement_12', 'Pull', 'Choose any tile and keep this card. Each turn, you can move one extra tile towards it. When you arrive, say what drew you there.'),
  mkCard('Movement', 'G13', 'movement_13', 'Quickening', 'Keep this card for the rest of the game. Each turn, you can move one extra tile for every Black card that has been set apart.'),
  // Group (purple): P2 Contact removed; these are P5.. (P1 Side by side updated, P3 Commune, P4 Regroup kept).
  mkCard('Group', 'P5',  'group_05', 'Witness', 'You might choose a player to tell one moment from their journey. The other players listen, then offer one word each.'),
  mkCard('Group', 'P6',  'group_06', 'Shelter', 'You might name something you fear. If you do, the other players offer, one at a time, something that helps.'),
  mkCard('Group', 'P7',  'group_07', 'Translate', 'You can ask a player to tell you one moment from their journey, then tell it back as you understood it. How are the two tellings different? How are they the same?'),
  mkCard('Group', 'P8',  'group_08', 'Carry', 'You might name something you are moving towards. Pick a player to say it back in their own words.'),
  mkCard('Group', 'P9',  'group_09', 'Ask', 'The player across from you may ask you one question about your story. You can answer, or decline and say why.'),
  mkCard('Group', 'P10', 'group_10', 'Fork', 'You might name one way your journey differs from that of the player beside you. Neither of you needs to change course.'),
  mkCard('Group', 'P11', 'group_11', 'Offer', "You can offer one part of your story to another player’s journey. Do they want to keep it? If they do, it is theirs now too."),
  mkCard('Group', 'P12', 'group_12', 'Trade a turning point', 'With the player to your left, you might swap one turning point from your stories. How does the borrowed one change yours?'),
  mkCard('Group', 'P13', 'group_13', 'Journey together', 'Choose a player. If they agree, for your next two turns you might move as one: each turn you agree on a single tile and move there together.'),
  mkCard('Group', 'P14', 'group_14', 'Reunion', 'You can pick a new tile and go there. Any player who wishes may join you, and say why they came.'),
  mkCard('Group', 'P15', 'group_15', 'Crossing', "If another player is on a tile next to yours, you might pause together and name what your two journeys share. If no one is next to you, the two nearest players can."),
  mkCard('Group', 'P16', 'group_16', 'Shared encounter', 'As a group, you might pick one Red card. Each player can write their own entry to it, then read one line aloud.'),
  mkCard('Group', 'P17', 'group_17', 'Gathering dusk', 'Keep this card. When the next Black card is picked, everyone might pause, and each player names one thing that has changed.'),
  // Encounter (red): R27 Song removed (duplicate of R21 Voice); these are R28..
  mkCard('Encounter', 'R28', 'encounter_28', 'Hand', 'A hand reaches for yours. Do you take it? Whose is it? Do you let go?'),
  mkCard('Encounter', 'R29', 'encounter_29', 'Child', 'You meet yourself as a child. What do they ask? What do you tell them? What do they already know?'),
  mkCard('Encounter', 'R30', 'encounter_30', 'Farewell', 'You say goodbye to a version of yourself. Who were they? What do you keep? What do you release?'),
  mkCard('Encounter', 'R31', 'encounter_31', 'Music', 'The air fills with music and everyone is moving. Do you join? How does your body move?'),
  mkCard('Encounter', 'R32', 'encounter_32', 'Carried question', 'A question may stay with you. If you keep this card, you can answer it the next time you pick a Blue card.'),
  mkCard('Encounter', 'R33', 'encounter_33', 'Slow truth', 'You might pick a Blue card and keep it beside you, unread. When the next Black card is picked, you can read it then and write what it means now.'),
  mkCard('Encounter', 'R34', 'encounter_34', 'Unfinished', 'You can write your entry but leave it open, with no ending. If you keep this card, finish it when the next Black card is picked.'),
  mkCard('Encounter', 'R35', 'encounter_35', 'Lured', "Something at the edge of the world is calling you. You might draw it: on a sticky note, make a new tile for what you imagine lies out there, and place it at the map’s edge. You can head towards it next turn."),
];

// Removals (by card_number) and overrides, applied after docx numbering so the
// kept cards' slugs/numbers do not shift (es/fr keys stay valid).
function applyRedesign(rows) {
  const EXCLUDE = new Set([
    'G1',                         // Reminiscence: flat, leans on untracked memory (replaced by Drawn back)
    'R27',                        // Song: identical to R21 Voice
    'P2',                         // Contact: mirror of P1 Encounter (merged into it)
    'K3', 'K6', 'K7', 'K11', 'K13', 'K18', // Countdown trim 18 -> 12
  ]);
  // Keyed by the docx card number, before the renumbering at the end of this function.
  const TEXT = {
    // P1 Encounter: merge of the old right/left pair into "a neighbour of your choice".
    P1: { title: 'Side by side', content: 'You can move to the tile of the nearest player. If you do, each of you shares one key part of your stories. How do they relate?' },
    // "pick" not "draw" for tiles/cards you take from a pile (house rule).
    P3: { content: 'Everyone shares one key element of their story. Each player reflects on what the others’ mean to their own. How are they different? How are they similar?' },
    G2: { title: 'New ground', content: 'Pick a new map tile. Place it. Go to it.' },
    G3: { content: 'Go to a tile where another player is.' },
    R20: { title: 'Hidden reflection' },
    R21: { title: 'Humming' },
    B27: { content: 'Above all else, it is about leaving a mark that I existed: I was here. I was hungry. I was defeated. I was happy. I was sad. I was in love. I was afraid. I was hopeful.' },
    P4: { content: 'Pick a new map tile. Everyone goes there. Pick a Red card. Together, write what happens.' },
    // 2026-10-19 operator card review.
    R1: { content: 'A gust of wind scatters your thoughts. Do you gather them back? How? How are they different now?' },
    R2: { content: 'As you walk by, you hear a mirror crack. What kind of mirror? What reflection remains? Is it even a reflection?' },
    R5: { content: 'You see something shimmering. Where is it? Do you look for it? Do you walk by? What is it?' },
    R7: { content: 'You leave something behind. What is it? Where do you leave it? Why?' },
    R11: { content: 'The ground responds to your steps. How?' },
    R14: { content: 'You turn into a shifting cloud. How does it feel? What changes? What stays the same?' },
    // 2026-10-19 tone pass: invitations as questions, no bare commands for social moves.
    R8: { content: 'A memory grows wild in this place. What does it become?' },
    R18: { content: 'You find a costume. What is it? Do you wear it? Do you keep it or leave it?' },
    R22: { content: 'You find a box labeled “Not yet”. Do you open it? What’s inside? Do you take it or leave it?' },
    R24: { content: 'You meet the shadow of another player. What do you trade with them?' },
  };
  // Flip few-designs-many-copies to many-designs-few-copies: core beats x2-3, rest unique.
  const COPIES = { P1: 3, P3: 3, P4: 2, G2: 3, G3: 3 };
  const kept = rows.filter((r) => !EXCLUDE.has(r.card_number));
  for (const r of kept) {
    if (TEXT[r.card_number]) {
      if (TEXT[r.card_number].title != null) r.titleText = TEXT[r.card_number].title;
      if (TEXT[r.card_number].content != null) r.contentText = TEXT[r.card_number].content;
    }
    if (COPIES[r.card_number] != null) r.copies = COPIES[r.card_number];
    if (AUTHOR_FIXES[r.card_number]) r.author_name = AUTHOR_FIXES[r.card_number];
  }
  // Face art for the new cards (2026-10-06). webp live in public/img/cards/<face>.webp,
  // generated outside the docx pipeline, so run the seeder with --no-art to keep them.
  const FACE = {
    encounter_28: 'hand', encounter_29: 'child', encounter_30: 'farewell', encounter_31: 'music',
    encounter_32: 'carried-question', encounter_33: 'slow-truth', encounter_34: 'unfinished', encounter_35: 'lured',
    movement_04: 'drawn-back', movement_05: 'root', movement_06: 'brink', movement_07: 'homecoming',
    movement_08: 'part-ways', movement_09: 'leap', movement_10: 'momentum', movement_11: 'wander',
    movement_12: 'pull', movement_13: 'quickening',
    group_05: 'witness', group_06: 'shelter', group_07: 'translate', group_08: 'carry', group_09: 'ask',
    group_10: 'fork', group_11: 'offer', group_12: 'trade', group_13: 'journey-together', group_14: 'reunion',
    group_15: 'crossing', group_16: 'shared-encounter', group_17: 'gathering-dusk',
  };
  for (const a of ADDITIONS) {
    const slug = a.titleKey.replace(/^cards\./, '').replace(/\.title$/, '');
    if (FACE[slug]) a.image_path = '/img/cards/' + FACE[slug] + '.webp';
  }
  // Close the gaps left by retired designs: number each deck 1..n in order, and
  // keep the i18n slug in step with the printed number (G1 -> movement_01).
  const all = kept.concat(ADDITIONS);
  const num = (r) => parseInt(r.card_number.slice(1), 10);
  const next = {};
  all.slice().sort((a, b) => a.card_number[0].localeCompare(b.card_number[0]) || num(a) - num(b))
    .forEach((r) => {
      const l = r.card_number[0];
      next[l] = (next[l] || 0) + 1;
      r.card_number = l + next[l];
      const slug = TYPE_SLUG[r.type_name] + '_' + String(next[l]).padStart(2, '0');
      r.titleKey = 'cards.' + slug + '.title';
      r.contentKey = 'cards.' + slug + '.content';
    });
  return all;
}

async function seed() {
  const reimport = process.argv.includes('--reimport');

  // Regenerate the responsive artwork from the masters every run (deterministic,
  // overwrites identical output). Skip with --no-art when only the DB matters.
  if (!process.argv.includes('--no-art')) {
    await generateFaces();
    await generateBacks();
  }

  const cells = parseCards();
  const rows = applyRedesign(buildRows(cells));

  const counts = {};
  rows.forEach((r) => { counts[r.type_name] = (counts[r.type_name] || 0) + 1; });
  console.log('Parsed unique cards:', JSON.stringify(counts), 'total', rows.length);

  const client = await db.connect();
  try {
    await client.query('BEGIN');

    // Migrate the legacy "Time" type name to "Countdown" so the upsert below
    // updates the existing row rather than orphaning it.
    await client.query("UPDATE card_types SET type_name = 'Countdown' WHERE type_name = 'Time'");

    // Upsert card_types (by type_name) with colour + letter.
    const typeMap = {};
    for (const d of DECKS) {
      const { rows: ex } = await client.query('SELECT id FROM card_types WHERE type_name = $1', [d.type_name]);
      if (ex.length) {
        await client.query('UPDATE card_types SET theme_color = $1, code_letter = $2 WHERE id = $3', [d.theme, d.letter, ex[0].id]);
        typeMap[d.type_name] = ex[0].id;
      } else {
        const { rows: inserted } = await client.query(
          'INSERT INTO card_types (type_name, card_back_path, theme_color, code_letter) VALUES ($1, $2, $3, $4) RETURNING id',
          [d.type_name, `/assets/cards/${TYPE_SLUG[d.type_name]}-back.png`, d.theme, d.letter]
        );
        typeMap[d.type_name] = inserted[0].id;
      }
    }

    const { rows: existing } = await client.query('SELECT COUNT(*) AS n FROM cards');
    if (Number(existing[0].n) > 0 && !reimport) {
      console.log(`cards already has ${existing[0].n} rows; pass --reimport to replace. Skipping.`);
      await client.query('ROLLBACK');
      return;
    }
    if (reimport) { await client.query('DELETE FROM cards'); console.log('Cleared existing cards.'); }

    for (const r of rows) {
      await client.query(
        `INSERT INTO cards
           (card_type_id, card_number, title, content, image_path, copies,
            author_name, author_link, illustrator_name, illustrator_link, show_author, show_illustrator)
         VALUES ($1, $2, $3, $4, $5, $6, $7, NULL, $8, NULL, $9, $10)`,
        [typeMap[r.type_name], r.card_number, r.titleKey, r.contentKey, r.image_path, r.copies,
         r.author_name, r.illustrator_name, r.show_author, r.show_illustrator]
      );
    }
    await client.query('COMMIT');
    console.log(`Inserted ${rows.length} cards.`);
    writeI18n(rows);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

seed()
  .then(() => { console.log('Seed complete.'); process.exit(0); })
  .catch((err) => { console.error('Seed failed:', err.message); process.exit(1); });
