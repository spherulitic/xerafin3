# Alphashark source art

All source images live here, outside `frontend/html`, so the originals are not
served by nginx. No PopCap names, art, audio, or trade dress are used.

## Source files

### `sharks-source.jpeg`

- **Source:** AI-generated for Xerafin using Nano Banana (Google Gemini image generation).
- **Created:** 2026-12-22 (from the source file's original modification date).

### `anglerfish-source.jpeg`, `barracuda-source.jpeg`, `garpike-source.jpeg`, `jellyfish-source.jpeg`, `lionfish-source.jpeg`, `octopus-source.jpeg`, `pufferfish-source.jpeg`, `stingray-source.jpeg`

- **Source:** AI-generated for Xerafin; created 2026-12-29.
- Each source is a `1152x864` white-background JPEG arranged as a `2x3` pose grid
  (same pose order as `sharks-source.jpeg`), kept here outside `frontend/html`
  so the original sources are not served by nginx.

### `seabed-source.jpeg`, `submersible-source.png`, `life-icon-source.png`

- **Source:** AI-generated for Xerafin using Nano Banana (Google Gemini image generation).
- **Created:** 2026-12-22.
- The two PNG sources were alpha-thresholded, trimmed, and palette-compressed
  with ImageMagick for repository storage; the processed game assets are
  derived from the full-resolution originals.

## Processed assets (ImageMagick 6.9.12-98)

### `frontend/html/images/alphashark/shark.png`

Derived from `sharks-source.jpeg` via the intermediate neutral sheet kept at
`shark-base.png`:

1. Crop the source `2x3` grid into `432x384` cells.
2. Flood-fill the white JPEG background to transparency from the top-left corner
   (`-fuzz 30%`), preserving enclosed white details such as teeth and belly shading.
3. Trim each pose, resize to 60% with Lanczos, and center it on a transparent
   `240x120` frame.
4. Stack the six frames in row-major order into a `480x360` (`2x3`) sheet.
5. Tint the neutral sheet for each tier (`azure`, `plum`, `palegreen`,
   `yellowgreen`, `crimson`) with a 55% colorize, stack the five tier sheets
   vertically, and palette-compress to 256 colors. The final sheet is
   `480x1800` (`2 columns x 15 rows`), with 3 rows / 6 frames per tier.

### New species sheets (2026-12-29)

`anglerfish.png`, `barracuda.png`, `garpike.png`, `jellyfish.png`,
`lionfish.png`, `octopus.png`, `pufferfish.png`, and `stingray.png` in
`frontend/html/images/alphashark/` are derived from the matching
`*-source.jpeg` files via neutral intermediates `<species>-base.png`:

1. Crop the source `2x3` grid into `576x288` cells.
2. Flood-fill the white JPEG background to transparency from the top-left corner
   (`-fuzz 30%`), preserving enclosed white details such as teeth, eyes, and
   belly shading.
3. Trim each pose, then apply one uniform Lanczos scale per species so the
   largest pose fits inside a `228x110` safe box with the original relative
   pose sizes preserved. Center each scaled pose on a transparent `240x120`
   frame.
4. Stack the six frames in row-major order into a `480x360` (`2x3`) neutral
   sheet kept at `frontend/art/alphashark/<species>-base.png`.
5. Tint the neutral sheet for each tier (`azure`, `plum`, `palegreen`,
   `yellowgreen`, `crimson`) with a 55% colorize, stack the five tier sheets
   vertically, and palette-compress to 256 colors. Each final species sheet is
   `480x1800` (`2 columns x 15 rows`) with the same frame layout and tier order
   as `shark.png`.

Frame map within each tier block (all species):

| Frame | Pose |
| --- | --- |
| 0 | Swim A (top-left) |
| 1 | Swim B (top-right) |
| 2 | Open-jaw / swallow (middle-left) |
| 3 | Dazed / hit (middle-right) |
| 4 | Defeat A (bottom-left) |
| 5 | Defeat B (bottom-right) |

### `frontend/html/images/alphashark/background.jpg`

Derived from `seabed-source.jpeg`: resized to `1200x675`, stripped, progressive
JPEG at quality 86 with 4:2:0 sampling.

### `frontend/html/images/alphashark/vessel.png`

Derived from `submersible-source.png`: alpha thresholded at 5% to remove edge
noise, trimmed, resized with Lanczos to fit `156x116`, centered on a transparent
`160x120` frame, stripped, and PNG-compressed.

### `frontend/html/images/alphashark/life.png`

Derived from `life-icon-source.png`: alpha thresholded at 5%, trimmed, resized
with Lanczos to fit `48x36`, centered on a transparent `48x36` frame, stripped,
and PNG-compressed.

The manifest in `frontend/html/js/alphasharkAssets.js` carries paths and
frame/pivot metadata for the background, vessel, life icon, and all nine enemy
species, and enables them by default. Missing or failed images still fall back to
another loaded species, the legacy `shark` sheet, or the renderer's procedural
drawing.

## Species selection

The renderer picks species visually from the alphagram length and rotates
deterministically by the shark id so a shark never changes species mid-life:

| Alphagram length | Species |
| --- | --- |
| 2-4 | `jellyfish`, `pufferfish`, `stingray` (rotation) |
| 5-7, 9+ | `shark`, `anglerfish`, `barracuda`, `garpike`, `lionfish`, `pufferfish`, `stingray` (rotation; every species except `jellyfish` and `octopus`) |
| 8 | `shark`, `anglerfish`, `barracuda`, `garpike`, `lionfish`, `octopus`, `pufferfish`, `stingray` (rotation; every species except `jellyfish`) |

If a selected species image fails to load, the renderer tries the other species
in the same length bucket, then `shark`, then any loaded species, then the
procedural shark body. Tier colors, count badges, alphagram labels, and gameplay
rules do not depend on species.

## Tier colors

Tier colors follow the number of **remaining** solutions and match the dark
palette used by Wall of Words and Cardbox Invaders: 1 remaining is `azure`,
2 is `plum`, 3 is `palegreen`, 4 is `yellowgreen`, and 5+ is `crimson`. A shark
recolors to the next tier as each solution is found.

## Audio

### `frontend/html/audio/chomp.mp3`

- **Source:** Pixabay sound effect by
  [freesound_community](https://pixabay.com/users/freesound_community-46691455/),
  provided by the project maintainer and used under the Pixabay Content
  License / terms at <https://pixabay.com/service/terms/>.
- **Use:** Alphashark shark-bite/miss sound. Reuses the existing Alphashark audio
  hook path (`audio/chomp.mp3`) instead of the shared `thePling.mp3` bell sound.
- Laser hit sounds remain the shared existing clips for now; a full Alphashark
  audio pass is tracked separately in #974.
