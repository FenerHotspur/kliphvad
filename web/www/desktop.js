// Windows laptop bridge: emulates the Android "Native" interface over the local KlipHvad.exe server.
(function () {
  if (window.Native || location.port !== '47810') return;
  window.KH_DESKTOP = true;
  const get = (m, q) => {
    const x = new XMLHttpRequest();
    x.open('GET', '/api/' + m + (q ? '?' + new URLSearchParams(q) : ''), false);
    x.send();
    try { return JSON.parse(x.responseText); } catch (e) { return null; }
  };
  const call = (m, q) => fetch('/api/' + m + (q ? '?' + new URLSearchParams(q) : '')).catch(() => {});
  window.Native = {
    getFolder: () => get('getFolder') || '',
    getMusic: () => get('getMusic') || '',
    clearMusic: () => get('clearMusic'),
    pickFolder: (which) => fetch('/api/pickFolder?which=' + which).then((r) => r.json())
      .then((r) => window.KH && KH.onPicked(r.key || null, r.uri || null)),
    list: (which) => JSON.stringify(get('list', { which }) || []),
    openOutput: (name) => get('openOutput', { name }),
    openOutputIn: (name, sub) => get('openOutput', { name, sub }),
    pickFile: () => fetch('/api/pickFile').then((r) => r.json()).then((u) => window.KH && KH.onPicked('file', u || null)),
    writeBytes: async (id, pos, u8) => (await (await fetch(`/api/write?id=${id}&pos=${pos}`, { method: 'POST', body: u8 })).json()),
    write: () => false,
    closeOutput: (id, keep) => get('closeOutput', { id, keep }),
    deleteVideo: (u) => call('deleteVideo', { u }),
    share: (u) => call('share', { u }),
    open: (u) => call('open', { u }),
    openGallery: () => call('openGallery'),
    notify: (t, b) => { try { if (Notification.permission === 'granted') new Notification(t, { body: b }); else Notification.requestPermission(); } catch (e) {} },
    takeCrash: () => '',
    memMB: () => get('memMB') || 8000,
    device: () => 'Windows laptop',
    sdk: () => 0,
  };
  setInterval(() => call('ping'), 20000); call('ping');
})();
