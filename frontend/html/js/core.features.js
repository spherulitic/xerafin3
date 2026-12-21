// Frontend feature flags. Loaded before core.xScripts.js so the script loader
// can skip feature-gated files without requesting them.
//
// window.XERAFIN_ENV is injected by frontend/Dockerfile from the NGINX_ENV
// build arg: local/dev builds default to "dev", prod builds to "prod".
// A localStorage override allows QA on any build without changing code:
//   localStorage.setItem('alphasharkEnabled', 'true')   // force on
//   localStorage.setItem('alphasharkEnabled', 'false')  // force off
// This is a visibility gate for work in progress, not an access control.
(function () {
  var env = (typeof window !== 'undefined' && typeof window.XERAFIN_ENV === 'string')
    ? window.XERAFIN_ENV
    : '';
  var defaults = {
    alphashark: env === 'dev'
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
