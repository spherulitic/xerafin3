// Alphashark optional art manifest (#940).
//
// Final assets land in #944. Entries are disabled by default so the renderer
// uses its procedural placeholders without issuing requests for files that do
// not exist yet. #944 can provide the files and flip `enabled` on; the loader
// falls back to procedural drawing on any missing/failed optional image.
var ALPHASHARK_ASSET_MANIFEST = {
  background: {
    src: 'images/alphashark/background.jpg',
    enabled: false,
    optional: true,
    frames: { cols: 1, rows: 1, width: 1200, height: 675 },
    pivot: { x: 0, y: 0 },
    labelAnchor: null
  },
  vessel: {
    src: 'images/alphashark/vessel.png',
    enabled: false,
    optional: true,
    frames: { cols: 1, rows: 1, width: 160, height: 120 },
    pivot: { x: 0.5, y: 0.5 },
    anchor: { x: 1132, y: 337.5 },
    labelAnchor: null
  },
  life: {
    src: 'images/alphashark/life.png',
    enabled: false,
    optional: true,
    frames: { cols: 1, rows: 1, width: 48, height: 36 },
    pivot: { x: 0.5, y: 0.5 },
    labelAnchor: null
  },
  shark: {
    src: 'images/alphashark/shark.png',
    enabled: false,
    optional: true,
    frames: {
      cols: 2,
      rows: 3,
      width: 240,
      height: 120,
      swim: [0, 1],
      swallow: [2],
      hit: [3],
      defeat: [4, 5]
    },
    pivot: { x: 0.5, y: 0.5 },
    labelAnchor: { x: 0, y: -76 }
  }
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { ALPHASHARK_ASSET_MANIFEST: ALPHASHARK_ASSET_MANIFEST };
}
