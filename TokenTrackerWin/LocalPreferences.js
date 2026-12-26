function installPreferences(origin, keys, saved) {
  if (window !== window.top || location.origin !== origin) return;
  window.__TOKENTRACKER_LOCAL_EXPORT__ = true;
  const report = key => chrome.webview.postMessage(JSON.stringify({
    type: "preference", key, value: localStorage.getItem(key)
  }));
  for (const key of keys) {
    if (localStorage.getItem(key) === null && saved[key]) localStorage.setItem(key, saved[key]);
    else if (localStorage.getItem(key) !== null) report(key);
  }
  for (const method of ["setItem", "removeItem"]) {
    const run = Storage.prototype[method];
    Storage.prototype[method] = function (key, ...args) {
      run.call(this, key, ...args);
      if (this === localStorage && keys.includes(key)) report(key);
    };
  }
}
