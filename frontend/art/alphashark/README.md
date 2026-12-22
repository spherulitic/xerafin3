# Alphashark source art

## `sharks-source.jpeg`

- **Source:** AI-generated for Xerafin using Nano Banana (Google Gemini image generation).
- **Created:** 2026-12-22 (from the source file's original modification date).
- **Third-party assets:** None. No PopCap names, art, audio, or trade dress are used.
- **Kept here:** This directory is outside `frontend/html`, so the raw source is not
  served by nginx.

## Processed asset

`frontend/html/images/alphashark/shark.png` is derived from `sharks-source.jpeg`
with ImageMagick 6.9.12-98:

1. Crop the source `2x3` grid into `432x384` cells.
2. Flood-fill the white JPEG background to transparency from the top-left corner
   (`-fuzz 30%`), preserving enclosed white details such as teeth and belly shading.
3. Trim each pose, resize to 60% with Lanczos, and center it on a transparent
   `240x120` frame.
4. Stack the six frames in row-major order into a `480x360` (`2x3`) sheet.

### Frame map

| Frame | Pose |
| --- | --- |
| 0 | Swim A (top-left) |
| 1 | Swim B (top-right) |
| 2 | Open-jaw / swallow (middle-left) |
| 3 | Dazed / hit (middle-right) |
| 4 | Defeat A (bottom-left) |
| 5 | Defeat B (bottom-right) |

The manifest in `frontend/html/js/alphasharkAssets.js` maps these poses and stays
disabled until the #944 renderer animation and tier presentation pass enables it.
