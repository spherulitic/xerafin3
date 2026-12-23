// Frontend feature flags. Loaded before core.xScripts.js so the script loader
// can skip feature-gated files without requesting them.
//
// Features are enabled by default in all builds. The localStorage override
// remains as an emergency kill switch / QA switch:
//   localStorage.setItem('alphasharkEnabled', 'false')  // force off
//   localStorage.setItem('alphasharkEnabled', 'true')   // force on
// This is a visibility gate, not an access control.
(function () {
  var defaults = {
    alphashark: true
  };
  var storageKeys = {
    alphashark: 'alphasharkEnabled'
  };

  function readOverride(name) {
    var key = storageKeys[name];
    if (!key) { return null; }
    try {
      var value = window.localStorage.getItem(key);
      if (value === 'true' || value === '1') { return true; }
      if (value === 'false' || value === '0') { return false; }
    }
    catch (e) {
      // Storage can be unavailable (private mode, embedded webview); use the default.
    }
    return null;
  }

  function featureEnabled(name) {
    if (!Object.prototype.hasOwnProperty.call(defaults, name)) { return false; }
    var override = readOverride(name);
    if (override !== null) { return override; }
    return defaults[name] === true;
  }

  window.xerafinFeatures = {
    enabled: featureEnabled,
    defaults: defaults,
    storageKeys: storageKeys
  };
})();
