// Alphashark optional art manifest (#940, #944, #995).
//
// Final visual assets are enabled by default. The loader still falls back to
// procedural drawing if any optional image fails to load.
var ALPHASHARK_ASSET_MANIFEST = (function () {
  var speciesFrames = {
    cols: 2,
    rows: 15,
    width: 240,
    height: 120,
    tierRows: 3,
    tierOrder: ['azure', 'plum', 'palegreen', 'yellowgreen', 'crimson'],
    swim: [0, 1],
    swallow: [2],
    hit: [3],
    defeat: [4, 5]
  };

  function speciesEntry(src) {
    return {
      src: src,
      enabled: true,
      optional: true,
      species: true,
      frames: speciesFrames,
      pivot: { x: 0.5, y: 0.5 },
      labelAnchor: { x: 0, y: -76 }
    };
  }

  return {
    background: {
      src: 'images/alphashark/background.jpg',
      enabled: true,
      optional: true,
      frames: { cols: 1, rows: 1, width: 1200, height: 675 },
      pivot: { x: 0, y: 0 },
      labelAnchor: null
    },
    vessel: {
      src: 'images/alphashark/vessel.png',
      enabled: true,
      optional: true,
      frames: { cols: 1, rows: 1, width: 160, height: 120 },
      pivot: { x: 0.5, y: 0.5 },
      anchor: { x: 1132, y: 337.5 },
      labelAnchor: null
    },
    life: {
      src: 'images/alphashark/life.png',
      enabled: true,
      optional: true,
      frames: { cols: 1, rows: 1, width: 48, height: 36 },
      pivot: { x: 0.5, y: 0.5 },
      labelAnchor: null
    },
    shark: speciesEntry('images/alphashark/shark.png'),
    anglerfish: speciesEntry('images/alphashark/anglerfish.png'),
    barracuda: speciesEntry('images/alphashark/barracuda.png'),
    garpike: speciesEntry('images/alphashark/garpike.png'),
    jellyfish: speciesEntry('images/alphashark/jellyfish.png'),
    lionfish: speciesEntry('images/alphashark/lionfish.png'),
    octopus: speciesEntry('images/alphashark/octopus.png'),
    pufferfish: speciesEntry('images/alphashark/pufferfish.png'),
    stingray: speciesEntry('images/alphashark/stingray.png')
  };
})();

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { ALPHASHARK_ASSET_MANIFEST: ALPHASHARK_ASSET_MANIFEST };
}
