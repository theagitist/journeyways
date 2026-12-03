/**
 * © 2026 Adri M. Licensed under the GNU Affero General Public License,
 * version 3 or later (AGPL-3.0-or-later). See LICENSE.
 *
 * Tile importer/seeder. The map tiles are the named square locations of the
 * physical board (post-it sized). Unlike the card decks there is no source
 * document: each tile is a single square source illustration in TILES_DIR
 * (not part of this repository; the converted art ships in public/img/tiles/).
 * This script converts those to webp under public/img/tiles/, then populates
 * `tile_sets` (canonical set 0) and `tiles`.
 *
 *   node src/utils/seedTiles.js            # seed only if tiles is empty
 *   node src/utils/seedTiles.js --reimport # wipe tiles and re-import (dev only)
 *
 * The tile name is stored as an i18n key (tiles.<slug>); the English text is
 * written into src/locales/en/translation.json. fr/es inherit via fallbackLng.
 * Every illustrated tile credits the illustrator (Adri M., show_illustrator = 1),
 * unlike cards. Named tiles are unique (copies 0). The one exception is the
 * blank tile: players draw their own locations on it, so it repeats. Its copy
 * count is a placeholder (5) until the real figure is provided.
 */
const path = require('node:path');
const fs = require('node:fs');
const sharp = require('sharp');
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });
const db = require('../db.js');

// Refuse to mutate production unless explicitly forced.
if (process.env.NODE_ENV === 'production' && process.env.SEED_FORCE !== '1') {
  console.error('Refusing to run seed:tiles with NODE_ENV=production. Set SEED_FORCE=1 to override.');
  process.exit(1);
}

// Source tile art: one ink-and-watercolour style across the whole set, square
// PNGs named by hyphenated slug. Set TILES_DIR to the folder that holds them.
const SRC_DIR = process.env.TILES_DIR
  || path.join(__dirname, '..', '..', 'source-art', 'tiles');
const OUT_DIR = path.join(__dirname, '..', '..', 'public', 'img', 'tiles');
const ILLUSTRATOR = 'Adri M.';
// The final tile set: 47 illustrated map locations and 7 blank tiles, 54 board
// tiles in all. There is no dedicated start tile: every tile is equal, the
// first one placed is the journey's origin. The blank tile repeats (players
// draw their own location on it).
const BLANK_COPIES = 7;
// Attribution is hidden for now (Adri M. is the sole illustrator). The name is
// still stored so it can be surfaced later by flipping show_illustrator.
const SHOW_ILLUSTRATOR = false;

// The canonical map tiles, in display order. All art lives in SRC_DIR, square PNGs named by hyphenated slug. `file` is that PNG;
// `slug` names the webp and the i18n key (underscored). The blank tile trails
// (no art: players draw their own location on it, so image is null and it
// repeats). The tile-back art (tile-back.png) is not listed here: it is the
// shared face-down back, not a drawable tile.
const TILES = [
  { name: 'The Clearing',       file: 'the-clearing.png',       slug: 'the_clearing' },
  { name: 'Abandoned Playground', file: 'abandoned-playground.png', slug: 'abandoned_playground' },
  { name: 'Buried Names Field', file: 'buried-names-field.png', slug: 'buried_names_field' },
  { name: 'Childhood House',    file: 'childhood-house.png',    slug: 'childhood_house' },
  { name: 'Mirror Lake',        file: 'mirror-lake.png',        slug: 'mirror_lake' },
  { name: 'Misty Trail',        file: 'misty-trail.png',        slug: 'misty_trail' },
  { name: 'Mountain Peak',      file: 'mountain-peak.png',      slug: 'mountain_peak' },
  { name: 'Night Way',          file: 'night-way.png',          slug: 'night_way' },
  { name: 'Singing Cave',       file: 'singing-cave.png',       slug: 'singing_cave' },
  { name: 'Star Bridge',        file: 'star-bridge.png',        slug: 'star_bridge' },
  { name: 'Study Room',         file: 'study-room.png',         slug: 'study_room' },
  { name: 'Tree Hollow',        file: 'tree-hollow.png',        slug: 'tree_hollow' },
  { name: 'Volcanic Ground',    file: 'volcanic-ground.png',    slug: 'volcanic_ground' },
  { name: 'Campsite',        file: 'campsite.png',        slug: 'campsite' },
  { name: 'Firefly Forest',  file: 'firefly-forest.png',  slug: 'firefly_forest' },
  { name: 'Northern Lights', file: 'northern-lights.png', slug: 'northern_lights' },
  { name: 'Childhood Room',  file: 'childhood-room.png',  slug: 'childhood_room' },
  { name: 'Dry Land',        file: 'dry-land.png',        slug: 'dry_land' },
  { name: 'Mushroom Hut',    file: 'mushroom-hut.png',    slug: 'mushroom_hut' },
  { name: 'Watchtower',      file: 'watchtower.png',      slug: 'watchtower' },
  { name: 'Ferris Wheel',    file: 'ferris-wheel.png',    slug: 'ferris_wheel' },
  { name: 'Bridge',          file: 'bridge.png',          slug: 'bridge' },
  { name: 'Dunes',           file: 'dunes.png',           slug: 'dunes' },
  { name: 'Church',          file: 'church.png',          slug: 'church' },
  { name: 'Park',            file: 'park.png',            slug: 'park' },
  { name: 'Fountain',        file: 'fountain.png',        slug: 'fountain' },
  { name: 'Skyline',         file: 'skyline.png',         slug: 'skyline' },
  { name: 'Island',          file: 'island.png',          slug: 'island' },
  { name: 'Crossroads',       file: 'crossroads.png',       slug: 'crossroads' },
  { name: 'The Platform',     file: 'platform.png',         slug: 'platform' },
  { name: 'Ferry Dock',       file: 'ferry-dock.png',       slug: 'ferry_dock' },
  { name: 'The Dancefloor',   file: 'dancefloor.png',       slug: 'dancefloor' },
  { name: 'Old Library',      file: 'old-library.png',      slug: 'old_library' },
  { name: 'Night Market',     file: 'night-market.png',     slug: 'night_market' },
  { name: 'Dressing Room',    file: 'dressing-room.png',    slug: 'dressing_room' },
  { name: 'Hall of Mirrors',  file: 'hall-of-mirrors.png',  slug: 'hall_of_mirrors' },
  { name: 'Shedding Grounds', file: 'shedding-grounds.png', slug: 'shedding_grounds' },
  { name: 'Overgrown Garden', file: 'overgrown-garden.png', slug: 'overgrown_garden' },
  { name: 'Blanket Fort',     file: 'blanket-fort.png',     slug: 'blanket_fort' },
  { name: 'Lantern Festival', file: 'lantern-festival.png', slug: 'lantern_festival' },
  { name: 'Hall of Doors',    file: 'hall-of-doors.png',    slug: 'hall_of_doors' },
  // 2026-10 batch, inspired by player-drawn sticky-note tiles, same style.
  { name: 'Home Village',     file: 'home-village.png',     slug: 'home_village' },
  { name: 'Great Boulder',    file: 'great-boulder.png',    slug: 'great_boulder' },
  { name: 'Wheel of Chance',  file: 'wheel-of-chance.png',  slug: 'wheel_of_chance' },
  { name: 'Wayfinding Star',  file: 'wayfinding-star.png',  slug: 'wayfinding_star' },
  { name: 'Tulip Field',      file: 'tulip-field.png',      slug: 'tulip_field' },
  { name: 'The Cosmos',       file: 'the-cosmos.png',       slug: 'the_cosmos' },
  { name: 'Blank',              file: null,                      slug: 'blank', blank: true },
];

// Responsive variants per tile. The source art is high resolution (2048 square);
// shipping that to every grid thumbnail would overload the browser. So each tile
// is emitted at three sizes, derived by a naming convention off the base slug:
//   <slug>-400.webp   small  - grid thumbnail
//   <slug>.webp       medium - default display (stored as image_path)
//   <slug>-full.webp  master - top resolution, high quality, kept for the
//                              lightbox / print / the API's full field
// Consumers pick per context (see tileController.variants). The master is capped
// at the source resolution (withoutEnlargement) so small sources are not blown up.
const VARIANTS = [
  { suffix: '-400',  size: 400,  quality: 74 },
  { suffix: '',      size: 900,  quality: 82 },
  { suffix: '-full', size: 2048, quality: 92, master: true },
];

/** Convert one source PNG to its square webp variants in public/img/tiles.
 * The canonical art is all square, so we resize with
 * fit: 'inside' + withoutEnlargement: the output stays square, is never padded
 * (which would frame a full-bleed dark tile like the-cosmos in white) and is
 * never upscaled past the source (the master keeps the art's native size). */
async function convertArt(tile) {
  const imgSlug = tile.slug.replace(/_/g, '-');
  const src = path.join(tile.dir || SRC_DIR, tile.file);
  if (!fs.existsSync(src)) { console.warn(`  ! missing source: ${tile.file}`); return null; }
  for (const v of VARIANTS) {
    const out = path.join(OUT_DIR, imgSlug + v.suffix + '.webp');
    await sharp(src)
      .resize(v.size, v.size, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: v.quality })
      .toFile(out);
  }
  return '/img/tiles/' + imgSlug + '.webp';
}

/** Build the tile rows (with art converted) ready for insert. */
async function buildRows() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const blankCopies = BLANK_COPIES;
  const rows = [];
  let idx = 0;
  for (const t of TILES) {
    idx += 1;
    const image_path = t.blank ? null : await convertArt(t);
    rows.push({
      tile_number: 'T' + idx,
      nameKey: 'tiles.' + t.slug,
      nameText: t.name,
      image_path,
      copies: t.blank ? blankCopies : 0,
      // Illustrator stored on illustrated tiles but hidden for now (sole illustrator).
      illustrator_name: t.blank ? null : ILLUSTRATOR,
      show_illustrator: SHOW_ILLUSTRATOR,
    });
  }
  return rows;
}

/** Merge generated tile names into en/translation.json (own the tiles namespace). */
function writeI18n(rows) {
  const p = path.join(__dirname, '..', 'locales', 'en', 'translation.json');
  const data = JSON.parse(fs.readFileSync(p, 'utf8'));
  // Rebuild the tiles namespace fresh so renamed/removed tiles leave no orphans.
  data.tiles = {};
  for (const r of rows) {
    const slug = r.nameKey.replace(/^tiles\./, '');
    data.tiles[slug] = r.nameText || '';
  }
  fs.writeFileSync(p, JSON.stringify(data, null, 2) + '\n');
  console.log(`Wrote ${rows.length} tile names to en/translation.json`);
}

async function seed() {
  const reimport = process.argv.includes('--reimport');
  const rows = await buildRows();
  console.log(`Prepared ${rows.length} tiles (${rows.filter((r) => r.image_path).length} illustrated, ${rows.filter((r) => r.copies > 0).length} repeating).`);

  const client = await db.connect();
  try {
    await client.query('BEGIN');

    // The canonical tile set (id 0) is seeded by SCHEMA.sql; make sure it exists
    // for a freshly created DB that ran this seeder before the row was present.
    const { rows: sets } = await client.query('SELECT id FROM tile_sets WHERE id = 0');
    if (!sets.length) {
      await client.query(
        `INSERT INTO tile_sets (id, slug, name, description, author)
         VALUES (0, 'canonical', 'Canonical', 'The original, immutable JOURNEYWAYS map tiles. Duplicate it to make an editable variant.', 'Adri M.')`
      );
    }

    const { rows: existing } = await client.query('SELECT COUNT(*) AS n FROM tiles');
    if (Number(existing[0].n) > 0 && !reimport) {
      console.log(`tiles already has ${existing[0].n} rows; pass --reimport to replace. Skipping.`);
      await client.query('ROLLBACK');
      return;
    }
    if (reimport) { await client.query('DELETE FROM tiles'); console.log('Cleared existing tiles.'); }

    for (const r of rows) {
      await client.query(
        `INSERT INTO tiles
           (tile_set_id, tile_number, name, image_path, copies, illustrator_name, illustrator_link, show_illustrator)
         VALUES (0, $1, $2, $3, $4, $5, NULL, $6)`,
        [r.tile_number, r.nameKey, r.image_path, r.copies, r.illustrator_name, r.show_illustrator]
      );
    }
    await client.query('COMMIT');
    console.log(`Inserted ${rows.length} tiles.`);
    writeI18n(rows);
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

seed()
  .then(() => { console.log('Tile seed complete.'); process.exit(0); })
  .catch((err) => { console.error('Tile seed failed:', err.message); process.exit(1); });
