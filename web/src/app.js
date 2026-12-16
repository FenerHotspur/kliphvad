import { analyze, planShorts, planMontage, vkey } from './engine.js';
import { renderShort } from './render.js';
import { makeSong } from './music.js';
import { mediaUrl } from './engine.js';
import { importInstagramZip } from './importer.js';

const N = window.Native || null;
const $ = (s, el = document) => el.querySelector(s);
const h = (tag, attrs = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else if (k === 'html') e.innerHTML = v;
    else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : document.createTextNode(k));
  return e;
};

// ---------- storage ----------
const ls = {
  get(k, d) { try { const v = localStorage.getItem('kh.' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('kh.' + k, JSON.stringify(v)); } catch (e) { console.warn('storage', e); } },
};
const DEFAULTS = { auto: true, batch: 20, target: 178, captions: true, upper: false, accent: '#FFE14D', music: 'auto', quality: 'auto', titleCard: true, threshold: 0.07, scale: 1, gpu: !!window.KH_DESKTOP, speed: window.KH_DESKTOP ? 'quality' : 'super', look: 'natural', signature: 'SJourney' };
let S = { ...DEFAULTS, ...ls.get('settings', {}) };
if (ls.get('ver', 0) < 16) { S.scale = 1; }
if (ls.get('ver', 0) < 17) { if (!window.KH_DESKTOP) S.speed = 'super'; ls.set('ver', 17); ls.set('settings', S); } // v1.6: resolution is chosen automatically now
const RAM = N && N.memMB ? N.memMB() : 8000;
const quality = () => (S.speed === 'quality' ? (RAM >= 5000 ? 'quality' : 'fast') : 'fast');
// ---------- persistent log ----------
let LOG = ls.get('log', []);
function plog(msg) { LOG.push(new Date().toTimeString().slice(0, 8) + ' ' + msg); LOG = LOG.slice(-120); ls.set('log', LOG); }
window.addEventListener('error', (e) => plog('JS hata: ' + e.message + ' @' + (e.filename || '').split('/').pop() + ':' + e.lineno));
window.addEventListener('unhandledrejection', (e) => plog('JS hata: ' + (e.reason && (e.reason.stack || e.reason.message) || e.reason)));
const setStage = (st) => ls.set('stage', st);
const saveS = () => ls.set('settings', S);
let AN = ls.get('an', {}); // key -> analysis
let RESULTS0 = ls.get('results', []);
// "used" = clips that really are inside a finished Short (self-healing after crashes)
let USED = new Set(RESULTS0.flatMap((r) => r.clips.map((c) => c.id.replace(/~\d+$/, ''))));
ls.set('used', [...USED]);
let SKIP = new Set(ls.get('skip', [])); // single clips that crashed the phone
const usedAll = () => new Set([...USED, ...SKIP]);
let RESULTS = RESULTS0;
let MUSICH = ls.get('musich', []);

// ---------- video source ----------
let testFiles = null; // browser testing: [{file,...}]
function listVideos() {
  if (window.KH_TEST && window.KH_TEST.files) return window.KH_TEST.files.map((f) => ({ uri: 'blob:' + f.name, name: f.name, size: f.size, mtime: f.lastModified, file: f }));
  if (testFiles) return testFiles;
  if (!N) return [];
  try { return JSON.parse(N.list('videos')); } catch { return []; }
}
function folderName() {
  const u = N ? N.getFolder() : (testFiles || window.KH_TEST ? 'Test' : '');
  if (!u) return '';
  if (window.KH_DESKTOP) return u.split(/[\\/]/).filter(Boolean).slice(-2).join('\\');
  try { const d = decodeURIComponent(u.split('/tree/')[1] || u); return d.replace(/^primary:/, '').replace(/^.*:/, '') || 'Telefon'; } catch { return u; }
}

// ---------- speech worker ----------
let worker = null, wid = 0;
const pending = new Map();
let modelCb = null;
function getWorker() {
  if (worker) return worker;
  worker = new Worker('/asr-worker.js', { type: 'module' });
  worker.onmessage = (e) => {
    const m = e.data;
    if (m.type === 'progress') modelCb && modelCb(m.p);
    else if (m.type === 'loaded') { const p = pending.get('load'); p && p.res(m.device); pending.delete('load'); }
    else if (m.type === 'result') { const p = pending.get(m.id); p && p.res(m.out); pending.delete(m.id); }
    else if (m.type === 'error') {
      const p = pending.get(m.id ?? 'load') || pending.get('load');
      if (p) { p.rej(new Error(m.error)); pending.delete(m.id ?? 'load'); }
    }
  };
  return worker;
}
function killWorker() { if (worker) { worker.terminate(); worker = null; pending.clear(); } }
function loadModel() {
  return new Promise((res, rej) => { pending.set('load', { res, rej }); getWorker().postMessage({ type: 'load', quality: quality(), gpu: S.gpu }); });
}
function transcribe(pcm, name) {
  if (window.KH_TEST && window.KH_TEST.transcripts) return Promise.resolve({ chunks: window.KH_TEST.transcripts[name] || [] });
  return new Promise((res, rej) => {
    const id = ++wid; pending.set(id, { res, rej });
    getWorker().postMessage({ type: 'run', id, audio: pcm, quality: quality(), gpu: S.gpu }, [pcm.buffer]);
  });
}

// ---------- music ----------
async function pickMusic() {
  if (S.music === 'off') return null;
  const last = MUSICH[MUSICH.length - 1];
  if (S.music === 'folder' && N && N.getMusic()) {
    let tracks = []; try { tracks = JSON.parse(N.list('music')); } catch {}
    if (tracks.length) {
      const recent = new Set(MUSICH.slice(-Math.min(MUSICH.length, tracks.length - 1)));
      const pool = tracks.filter((t) => !recent.has(t.uri));
      const t = (pool.length ? pool : tracks)[Math.floor(Math.random() * (pool.length || tracks.length))];
      try {
        const buf = await (await fetch(mediaUrl(t.uri))).arrayBuffer();
        const ac = new OfflineAudioContext(2, 1, 48000);
        const ab = await ac.decodeAudioData(buf);
        MUSICH.push(t.uri); ls.set('musich', MUSICH.slice(-30));
        return { buffer: ab, offset: ab.duration > 60 ? Math.random() * (ab.duration * 0.3) : 0, duck: 0.16, full: 0.55, name: t.name };
      } catch (e) { console.warn('music decode', e); }
    }
  }
  const seed = (Math.random() * 2 ** 31) | 0;
  const song = makeSong(seed, last && last.style, S.look !== 'energetic');
  MUSICH.push({ style: song.style, seed }); ls.set('musich', MUSICH.slice(-30));
  return { song, duck: S.look !== 'energetic' ? 0.13 : 0.22, full: S.look !== 'energetic' ? 0.42 : 0.6, name: song.name };
}

// ---------- UI ----------
const app = $('#app');
let view = 'home', running = null, autoTimer = null;

function header(title, back) {
  return h('header', {},
    back ? h('button', { class: 'icon', onclick: () => go('home') }, '←') : h('div', { class: 'logo' }, h('span', { class: 'dot' }), 'KlipHvad'),
    back ? h('h2', {}, title) : h('div', { class: 'sub' }, 'Reels → 3 dk Shorts'),
    !back && h('button', { class: 'icon', onclick: () => go('settings') }, '⚙'),
  );
}

function stats() {
  const vids = listVideos();
  const nNew = vids.filter((v) => { const a = AN[vkey(v)]; return !a || (a.bad && (a.tries || 0) < 3); }).length;
  return { total: vids.length, nNew };
}

function home() {
  const f = folderName() || (N && listVideos().length ? 'İçe aktarılanlar' : '');
  const st = f ? stats() : { total: 0, nNew: 0 };
  const box = h('main', {},
    h('section', { class: 'card folder' },
      h('div', { class: 'row' },
        h('div', {}, h('div', { class: 'label' }, 'Reels klasörü'), h('div', { class: 'big' }, f || 'Henüz seçilmedi')),
        h('button', { class: 'ghost', onclick: () => pick('videos') }, f ? 'Değiştir' : 'Seç')),
      f && h('div', { class: 'chips' },
        h('span', { class: 'chip' }, st.total + ' video'),
        h('span', { class: 'chip ' + (st.nNew ? 'hot' : '') }, st.nNew + ' yeni'),
        h('span', { class: 'chip' }, RESULTS.length + ' Shorts')),
      f && RESULTS.length > 0 && h('div', { class: 'muted', style: 'margin-top:10px' }, window.KH_DESKTOP ? '💾 Shorts\'lar: Videolar\\KlipHvad ' : '💾 Shorts\'lar: Galeri → KlipHvad albümü ', h('button', { class: 'pill', onclick: (e) => { e.stopPropagation(); N && N.openGallery(); } }, 'Aç')),
    ),
    h('div', { class: 'modes' }, [
      ['super', '♫ Müzikli montaj', 'Quik gibi · ritme göre · hızlı'],
      ['balanced', '◐ Konuşmalı', 'Danca altyazı · yavaş'],
      ['quality', '◆ Kaliteli', 'En doğru altyazı · laptop'],
    ].map(([k, t, d]) => h('button', { class: 'mode ' + (S.speed === k ? 'on' : ''), onclick: () => { S.speed = k; saveS(); render(); } }, h('b', {}, t), h('span', {}, d)))),
    h('button', { class: 'cta', disabled: !f, onclick: () => start(true) },
      h('span', { class: 'spark' }, '✦'), st.nNew ? `${Math.min(st.nNew, S.batch)} yeni Reels'ten Shorts yap` : 'Shorts yap'),
    h('section', { class: 'card' },
      h('div', { class: 'row' },
        h('div', {}, h('div', { class: 'label' }, 'Kendi hikâyelerin'), h('div', { class: 'muted' }, 'Instagram arşiv zip\'ini seç ya da Instagram\'da bir videoyu Paylaş → KlipHvad yap.')),
        h('button', { class: 'ghost', onclick: () => N && N.pickFile && N.pickFile() }, '📦 Zip')),
      h('details', { style: 'margin-top:8px' }, h('summary', { class: 'muted' }, 'Zip nasıl indirilir?'),
        h('ol', { class: 'muted', style: 'padding-left:18px;margin:6px 0' },
          h('li', {}, 'Instagram → Profil → ☰ → Hesaplar Merkezi'),
          h('li', {}, 'Bilgilerin ve izinlerin → Bilgilerini dışa aktar'),
          h('li', {}, 'Dışa aktarma oluştur → Cihaza aktar'),
          h('li', {}, 'Bilgileri özelleştir: sadece "İçerikler" (hikâyeler), medya kalitesi: Yüksek'),
          h('li', {}, 'Hazır olunca gelen zip\'i indir, burada 📦 Zip ile seç')))),
    h('section', { class: 'card toggle', onclick: () => { S.auto = !S.auto; saveS(); render(); } },
      h('div', {}, h('div', { class: 'big' }, 'Otomatik mod'), h('div', { class: 'muted' }, 'Uygulamayı açınca yeni Reels\'leri kendisi bulur, seçer, kurgular ve bildirim atar.')),
      h('div', { class: 'switch ' + (S.auto ? 'on' : '') }, h('i'))),
    RESULTS.length ? h('h3', {}, 'Son Shorts') : h('div', { class: 'empty' },
      h('div', { class: 'emptyart' }, '▶'),
      h('p', {}, 'Klasörü seç, gerisini KlipHvad halleder: Danca konuşmaları dinler, aynı konudaki Reels\'leri birleştirir, en ilginç anlardan 3 dakikalık Shorts yapar.')),
    h('div', { class: 'grid' }, RESULTS.slice(0, 12).map(card)),
  );
  return box;
}

function fmt(t) { t = Math.round(t); return Math.floor(t / 60) + ':' + String(t % 60).padStart(2, '0'); }

function card(r) {
  return h('article', { class: 'short', onclick: () => go('detail', r.id) },
    h('div', { class: 'thumb', style: r.thumb ? `background-image:url(${r.thumb})` : '' }, h('span', { class: 'dur' }, fmt(r.dur))),
    h('div', { class: 'title' }, r.title));
}

function detail(id) {
  const r = RESULTS.find((x) => x.id === id);
  if (!r) return home();
  const sel = new Set(r.clips.map((c) => c.id));
  const tl = h('div', { class: 'timeline' }, r.clips.map((c, i) => {
    const el = h('div', { class: 'clip on', onclick: () => { el.classList.toggle('on'); sel.has(c.id) ? sel.delete(c.id) : sel.add(c.id); } },
      h('div', { class: 'cnum' }, i === 0 ? 'Kanca' : String(i + 1)),
      h('div', { class: 'cbody' },
        h('div', { class: 'cname' }, c.name + ' · ' + fmt(c.s) + '–' + fmt(c.e)),
        h('div', { class: 'ctext' }, c.text ? '“' + c.text.slice(0, 140) + (c.text.length > 140 ? '…' : '') + '”' : '(konuşma yok)')),
      h('div', { class: 'cdur' }, Math.round(c.e - c.s) + 's'));
    return el;
  }));
  return h('main', {},
    h('div', { class: 'hero' },
      h('div', { class: 'thumb lg', style: r.thumb ? `background-image:url(${r.thumb})` : '', onclick: () => open(r) }, h('span', { class: 'play' }, '▶')),
      h('div', { class: 'meta' },
        h('div', { class: 'title' }, r.title),
        h('div', { class: 'muted' }, fmt(r.dur) + ' · ' + r.clips.length + ' klip · ' + (r.music || '')),
        h('div', { class: 'tags' }, (r.tags || []).join(' ')),
        h('div', { class: 'btns' },
          h('button', { class: 'pill', onclick: () => open(r) }, '▶ Oynat'),
          h('button', { class: 'pill', onclick: () => share(r) }, window.KH_DESKTOP ? '📂 Dosyayı göster' : '↗ YouTube\'a'),
          h('button', { class: 'pill', onclick: () => copy(r.title + '\n\n' + (r.tags || []).join(' ')) }, '⧉ Başlık')),
      )),
    h('h3', {}, 'Kurgu (dokun = çıkar)'),
    tl,
    h('div', { class: 'btns wide' },
      h('button', { class: 'cta small', onclick: () => remake(r, sel) }, '↻ Yeniden yap (yeni müzik)'),
      h('button', { class: 'ghost danger', onclick: () => del(r) }, 'Sil')),
  );
}

function settings() {
  const opt = (label, key, opts) => h('div', { class: 'set' }, h('div', { class: 'label' }, label),
    h('div', { class: 'seg' }, opts.map(([v, t]) => h('button', { class: S[key] === v ? 'on' : '', onclick: () => { S[key] = v; saveS(); if (key === 'music' && v === 'folder' && N && !N.getMusic()) pick('music'); render(); } }, t))));
  return h('main', {},
    opt('Shorts uzunluğu', 'target', [[178, '3:00'], [120, '2:00'], [58, '1:00']]),
    opt('Bir seferde en fazla', 'batch', [[10, '10 video'], [20, '20 video'], [40, '40 video']]),
    opt('Danca altyazı', 'captions', [[true, 'Açık'], [false, 'Kapalı']]),
    S.look === 'energetic' && opt('Altyazı rengi', 'accent', [['#FFE14D', 'Sarı'], ['#D7FF3A', 'Lime'], ['#7CF3FF', 'Buz'], ['#FFFFFF', 'Beyaz']]),
    S.look === 'energetic' && opt('Büyük harf', 'upper', [[false, 'Normal'], [true, 'BÜYÜK']]),
    opt('Açılış başlığı', 'titleCard', [[true, 'Göster'], [false, 'Yok']]),
    opt('Müzik', 'music', [['auto', 'Otomatik (her video farklı)'], ['folder', 'Kendi müzik klasörüm'], ['off', 'Yok']]),
    S.music === 'folder' && h('button', { class: 'ghost', onclick: () => pick('music') }, 'Müzik klasörünü seç'),
    opt('Stil', 'look', [['natural', 'Doğal (kanal stili)'], ['energetic', 'Enerjik']]),
    opt('İmza (sol üst)', 'signature', [['SJourney', 'SJourney'], ['BA. Dågæn', 'BA. Dågæn'], ['none', 'Yok']]),
    opt('Video kalitesi', 'scale', [[1, '1080p'], [0.6667, '720p'], [0.5, '540p']]),
    opt('GPU ile tanıma (deneysel)', 'gpu', [[false, 'Kapalı'], [true, 'Açık']]),
    h('div', { class: 'set' }, h('div', { class: 'label' }, 'Hata kaydı'),
      h('div', { class: 'log', style: 'max-height:220px;overflow:auto;font-size:11px' }, (LOG.length ? LOG.slice(-40) : ['Kayıt yok']).map((l) => h('div', {}, l))),
      h('button', { class: 'ghost', onclick: () => copy(`KlipHvad ${N && N.device ? N.device() + ' Android API ' + N.sdk() : ''} RAM ${RAM}MB\n` + LOG.join('\n')) }, 'Kaydı kopyala')),
    opt('Konu ayırma', 'threshold', [[0.04, 'Geniş'], [0.07, 'Normal'], [0.12, 'Sıkı']]),
    h('p', { class: 'muted' }, 'Model ilk kullanımda bir kez indirilir, sonra internetsiz çalışır. Shorts\'lar galeride Movies/KlipHvad klasörüne kaydedilir.'),
    h('button', { class: 'ghost danger', onclick: () => { if (confirm('Analiz hafızası silinsin mi? (Tüm Reels yeniden incelenir)')) { AN = {}; USED = new Set(); SKIP = new Set(); ls.set('an', AN); ls.set('used', []); ls.set('skip', []); render(); } } }, 'Hafızayı sıfırla'),
  );
}

// ---------- run screen ----------
const steps = [
  ['scan', 'Reels taranıyor'], ['model', 'Danca model hazırlanıyor'], ['listen', 'Danca dinleniyor'],
  ['topics', 'Konular ve en iyi anlar seçiliyor'], ['render', 'Shorts kurgulanıyor'],
];
function runView() {
  const r = running || {};
  return h('main', {},
    h('div', { class: 'runtop' },
      h('canvas', { id: 'pv', width: 216, height: 384 }),
      h('div', { class: 'steps' }, steps.map(([k, t]) => {
        const st = (r.steps || {})[k] || {};
        return h('div', { class: 'step ' + (st.state || '') },
          h('div', { class: 'srow' }, h('span', { class: 'sic' }, st.state === 'done' ? '✓' : st.state === 'act' ? '●' : '○'), t,
            h('span', { class: 'snote' }, st.note || '')),
          h('div', { class: 'bar' }, h('i', { style: `width:${Math.round((st.p || 0) * 100)}%` })));
      }))),
    h('div', { class: 'log' }, (r.log || []).slice(-4).map((l) => h('div', {}, l))),
    h('button', { class: 'ghost danger', onclick: () => { r.ctrl && r.ctrl.abort(); } }, 'Durdur'),
  );
}
function stepUpd(k, patch) {
  if (!running) return;
  running.steps[k] = { ...(running.steps[k] || {}), ...patch };
  if (view !== 'run') return;
  const idx = steps.findIndex((s) => s[0] === k);
  const el = document.querySelectorAll('.step')[idx];
  if (!el) return render();
  const st = running.steps[k];
  el.className = 'step ' + (st.state || '');
  el.querySelector('.sic').textContent = st.state === 'done' ? '✓' : st.state === 'act' ? '●' : '○';
  el.querySelector('.snote').textContent = st.note || '';
  el.querySelector('.bar i').style.width = Math.round((st.p || 0) * 100) + '%';
}
function log(msg) {
  if (!running) return; running.log.push(msg);
  const el = $('.log'); if (el) el.replaceChildren(...running.log.slice(-4).map((l) => h('div', {}, l)));
}
let pvLast = 0;
function previewFrame(canvas) {
  const now = performance.now(); if (now - pvLast < 200) return; pvLast = now;
  const pv = $('#pv'); if (pv) pv.getContext('2d').drawImage(canvas, 0, 0, 216, 384);
}

// output size: no point rendering 1080p from 480p–720p sources on a phone
function autoScale(sh) {
  const src = Math.max(...sh.clips.map((c) => Math.max(c.w || 0, c.h || 0)), 0);
  const auto = window.KH_DESKTOP ? 1 : src >= 1700 ? 1 : 0.6667;
  return Math.min(S.scale || 1, auto);
}
async function start(manual) {
  if (running) return go('run');
  clearTimeout(autoTimer);
  const ctrl = new AbortController();
  running = { steps: {}, log: [], ctrl };
  go('run');
  const made = [];
  try {
    // 1. scan
    stepUpd('scan', { state: 'act', p: 0.3 });
    const vids = listVideos();
    const fresh = vids.filter((v) => { const a = AN[vkey(v)]; return !a || (a.bad && (a.tries || 0) < 3) || (a.noAsr && S.speed !== 'super' && !a.used); }).sort((a, b) => b.mtime - a.mtime).slice(0, S.batch);
    stepUpd('scan', { state: 'done', p: 1, note: `${vids.length} video, ${fresh.length} yeni` });
    // 2+3. listen
    const useAsr = S.speed !== 'super';
    if (fresh.length && useAsr && !(window.KH_TEST && window.KH_TEST.transcripts)) {
      stepUpd('model', { state: 'act', note: 'ilk sefer indirilir' });
      const files = {};
      modelCb = (p) => {
        if (p.status === 'progress' && p.total) {
          files[p.file] = [p.loaded, p.total];
          const L = Object.values(files).reduce((a, x) => a + x[0], 0), T = Object.values(files).reduce((a, x) => a + x[1], 0);
          stepUpd('model', { p: L / T, note: `${(L / 1e6).toFixed(0)}/${(T / 1e6).toFixed(0)} MB` });
        }
      };
      let dev;
      try { dev = await loadModel(); } catch (e) { plog('model hatası: ' + e.message); throw new Error('Danca model indirilemedi (' + e.message + '). İnternet/Wi-Fi bağlantısını kontrol et.'); }
      stepUpd('model', { state: 'done', p: 1, note: dev === 'webgpu' ? 'GPU' : String(dev).includes('hızlı') ? 'CPU · hızlı model' : 'CPU' });
    } else stepUpd('model', { state: 'done', p: 1, note: useAsr ? 'hazır' : 'atlandı (süper hızlı)' });
    stepUpd('listen', { state: 'act', p: 0 });
    let i = 0;
    for (const v of fresh) {
      if (ctrl.signal.aborted) throw new Error('Durduruldu');
      stepUpd('listen', { p: i / fresh.length, note: `${i + 1}/${fresh.length}` });
      setStage({ stage: 'listen', item: vkey(v), name: v.name, t: Date.now() });
      try {
        const a = await analyze(v, useAsr ? (pcm) => transcribe(pcm, v.name) : null);
        AN[a.key] = a; ls.set('an', AN);
        plog(`ok ${v.name}: ${a.dur} sn, ${a.w}x${a.h}, ${a.segs.length} cümle, ses=${a.how}`);
        log(`✓ ${v.name}: ${a.segs.length ? a.segs.map((s) => s.t).join(' ').slice(0, 60) + '…' : 'konuşma yok'}`);
      } catch (e) {
        console.warn(e); log(`✗ ${v.name}: ${e.message}`); plog(`video hatası ${v.name}: ${e.message}`);
        const prev = AN[vkey(v)];
        AN[vkey(v)] = { key: vkey(v), uri: v.uri, name: v.name, bad: true, err: e.message, tries: ((prev && prev.tries) || 0) + 1, segs: [], rms: [], dur: 0 }; ls.set('an', AN);
        running.fails = (running.fails || 0) + 1; running.lastErr = e.message;
      }
      i++;
    }
    stepUpd('listen', { state: 'done', p: 1, note: `${fresh.length} video` });
    killWorker(); // free the speech model's memory before rendering
    // 4. plan
    stepUpd('topics', { state: 'act', p: 0.5 });
    const inFolder = new Set(vids.map(vkey));
    const pool = Object.values(AN).filter((a) => inFolder.has(a.key) && !a.bad && a.dur > 1);
    let plan;
    if (S.speed === 'super') {
      // Quik-style: each Short gets its own song, cuts land on that song's beat
      const shorts = [], used = usedAll();
      for (let n = 0; n < 6; n++) {
        const music = await pickMusic();
        const sh = planMontage(pool, { used, bpm: music && music.song ? music.song.bpm : 120, target: S.target, seed: Date.now() + n, minLen: n ? 45 : 12 });
        if (!sh) break;
        sh.music = music; sh.clips.forEach((c) => used.add(c.id)); shorts.push(sh);
      }
      plan = { shorts, groups: [{}] };
    } else plan = planShorts(pool, { target: S.target, used: usedAll(), threshold: S.threshold, seed: Date.now() & 0xffffff });
    stepUpd('topics', { state: 'done', p: 1, note: `${plan.groups.length} konu → ${plan.shorts.length} Shorts` });
    const secs = pool.reduce((t, a) => t + a.dur, 0);
    running.summary = { videos: vids.length, fresh: fresh.length, ok: pool.length, speech: pool.filter((a) => a.segs.length).length, secs, groups: plan.groups.length, planned: plan.shorts.length };
    plog(`plan: ${pool.length} video, ${Math.round(secs)} sn malzeme, ${plan.groups.length} konu → ${plan.shorts.length} Shorts`);
    if (!plan.shorts.length) { log('Yeterli yeni malzeme yok (en az ~45 sn lazım).'); }
    // 5. render
    const videos = new Map(vids.map((v) => [vkey(v), v]));
    const anMap = new Map(Object.entries(AN));
    let k = 0;
    for (const sh of plan.shorts) {
      if (ctrl.signal.aborted) throw new Error('Durduruldu');
      stepUpd('render', { state: 'act', note: `${k + 1}/${plan.shorts.length}`, p: k / plan.shorts.length });
      setStage({ stage: 'render', item: [], name: sh.title, t: Date.now() });
      const kk = autoScale(sh);
      plog(`render başla: ${sh.title} (${sh.clips.length} klip, ${Math.round(1920 * kk)}p)`);
      const music = sh.music || (await pickMusic()); delete sh.music;
      log(`🎬 "${sh.title}" · ${sh.clips.length} klip · ${music ? music.name : 'müziksiz'}`);
      const res = await renderShort(sh, {
        analyses: anMap, videos, music, signal: ctrl.signal, preview: previewFrame, onLog: (m) => { log(m); plog(m); },
        onClip: (c) => setStage({ stage: 'render', item: [c.id], name: c.name, t: Date.now() }),
        style: { captions: S.captions, accent: S.accent, upper: S.upper, titleCard: S.titleCard, scale: kk, look: S.look, signature: S.signature === 'none' ? '' : S.signature },
        fileName: 'KlipHvad_' + new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '') + '_' + (k + 1) + '.mp4',
        onProgress: (p) => stepUpd('render', { p: (k + p) / plan.shorts.length }),
      });
      sh.clips.forEach((c) => USED.add(c.id.replace(/~\d+$/, '')));
      ls.set('used', [...USED]);
      const rec = { ...sh, uri: res.uri, thumb: res.thumb, dur: res.dur, music: music ? music.name : 'müziksiz', created: Date.now() };
      RESULTS.unshift(rec); ls.set('results', RESULTS.slice(0, 200));
      made.push(rec); k++;
      plog(`render bitti: ${res.codec}, ${res.dur.toFixed(0)} sn`);
    }
    stepUpd('render', { state: 'done', p: 1, note: `${made.length} hazır` });
    setStage(null); ls.set('crashes', {});
    if (made.length && N) N.notify('KlipHvad', `${made.length} yeni Shorts hazır 🎬`);
    finishRun({ made, ...running });
  } catch (e) {
    console.error(e);
    setStage(null); plog('Hata: ' + (e.stack || e.message));
    finishRun({ made, ...running, error: e.message });
  }
}

async function runImport(uri) {
  if (running) return toast('Önce mevcut iş bitsin');
  running = { steps: {}, log: [], ctrl: new AbortController(), importing: true };
  view = 'import'; render();
  const done = new Set(ls.get('imported', []));
  try {
    const r = await importInstagramZip(uri, (p) => {
      const el = $('#imp');
      if (el) el.replaceChildren(h('div', { class: 'big' }, `${p.saved} hikâye kaydedildi`), h('div', { class: 'muted' }, `${p.found} bulundu · %${Math.round(p.p * 100)} okundu`), h('div', { class: 'bar' }, h('i', { style: `width:${Math.round(p.p * 100)}%` })), h('div', { class: 'muted' }, p.current));
    }, done);
    r.names.forEach((n) => done.add(n)); ls.set('imported', [...done]);
    plog(`arşiv: ${r.found} hikâye videosu, ${r.saved} yeni, ${r.skipped} zaten vardı`);
    running = null;
    LAST = { made: [], summary: null, log: [r.found ? `✓ ${r.saved} yeni hikâye eklendi (${r.skipped} zaten vardı)` : 'Bu zip\'te hikâye videosu bulunamadı. Dışa aktarırken "İçerikler"i seçtiğinden emin ol.'], imported: r };
    go('home'); toast(r.saved ? `${r.saved} hikâye eklendi ✓` : 'Yeni hikâye yok');
    if (r.saved && S.auto) maybeAuto();
  } catch (e) {
    plog('arşiv hatası: ' + e.message); running = null; go('home'); toast('Zip okunamadı: ' + e.message);
  }
}
let LAST = null;
function finishRun(r) { killWorker(); running = null; LAST = r; go('done'); }
function doneView() {
  const r = LAST || { made: [] }, sm = r.summary || {};
  const ok = r.made.length > 0;
  let why = '';
  if (r.error) why = r.error;
  else if (!ok && sm.ok === 0 && (r.fails || 0) > 0) why = `Videolar okunamadı (${r.fails} hata). Son hata: ${r.lastErr}`;
  else if (!ok && sm.videos === 0) why = 'Seçilen klasörde video bulunamadı. Reels\'lerin olduğu klasörü seç.';
  else if (!ok && sm.fresh === 0 && sm.planned === 0) why = 'Yeni Reels yok — klasördeki videolar zaten kullanıldı. Yeni Reels indir ya da Ayarlar → Hafızayı sıfırla.';
  else if (!ok) why = `Malzeme yetmedi: ${Math.round(sm.secs || 0)} sn video var, bir Shorts için en az ~45 sn konuşmalı/sesli bölüm gerekiyor.`;
  return h('main', {},
    h('section', { class: 'card' },
      h('div', { class: 'big' }, ok ? `✓ ${r.made.length} Shorts hazır` : '✗ Shorts yapılamadı'),
      why && h('p', { class: 'muted', style: 'color:#FF8FA3' }, why),
      sm.videos != null && h('div', { class: 'chips' },
        h('span', { class: 'chip' }, `${sm.videos} video`), h('span', { class: 'chip' }, `${sm.fresh} incelendi`),
        h('span', { class: 'chip' }, `${sm.speech} konuşmalı`), h('span', { class: 'chip' }, `${sm.groups} konu`))),
    ok && h('section', { class: 'card' },
      h('div', { class: 'label' }, 'Nereye kaydedildi?'),
      h('div', { class: 'big' }, window.KH_DESKTOP ? 'Videolar → KlipHvad klasörü' : 'Galeri → KlipHvad albümü'),
      h('div', { class: 'muted' }, window.KH_DESKTOP ? 'C:\\Users\\…\\Videos\\KlipHvad' : 'Telefon hafızası: Movies/KlipHvad'),
      h('div', { class: 'btns' }, h('button', { class: 'pill', onclick: () => N && N.openGallery() }, window.KH_DESKTOP ? '📂 Klasörü aç' : '🖼 Galeriyi aç'))),
    ok && h('div', { class: 'grid' }, r.made.map(card)),
    h('div', { class: 'log' }, (r.log || []).slice(-8).map((l) => h('div', {}, l))),
    h('div', { class: 'btns wide' },
      !ok && h('button', { class: 'ghost', onclick: () => copy(`KlipHvad v1.7 ${N && N.device ? N.device() + ' API ' + N.sdk() : ''} RAM ${RAM}MB\n` + LOG.join('\n')) }, '⧉ Hata kaydını kopyala (bana gönder)'),
      h('button', { class: 'cta small', onclick: () => go('home') }, 'Tamam')));
}

// ---------- actions ----------
function open(r) { if (N) N.open(r.uri); else window.open(r.uri); }
function share(r) { if (N) N.share(r.uri); else window.open(r.uri); }
function copy(t) {
  const fb = () => { const ta = h('textarea', {}); ta.value = t; document.body.append(ta); ta.select(); try { document.execCommand('copy'); toast('Kopyalandı'); } catch { toast('Kopyalanamadı'); } ta.remove(); };
  if (navigator.clipboard) navigator.clipboard.writeText(t).then(() => toast('Kopyalandı'), fb); else fb();
}
function del(r) {
  if (!confirm('Bu Shorts silinsin mi? (Reels\'ler tekrar kullanılabilir olur)')) return;
  if (N && r.uri) N.deleteVideo(r.uri);
  r.clips.forEach((c) => USED.delete(c.id.replace(/~\d+$/, ''))); ls.set('used', [...USED]);
  RESULTS = RESULTS.filter((x) => x.id !== r.id); ls.set('results', RESULTS);
  go('home');
}
async function remake(r, sel) {
  if (running) return;
  const sh = { ...r, id: 's' + Date.now().toString(36), clips: r.clips.filter((c) => sel.has(c.id)) };
  if (!sh.clips.length) return toast('En az bir klip seç');
  const ctrl = new AbortController();
  running = { steps: { scan: { state: 'done', p: 1 }, model: { state: 'done', p: 1 }, listen: { state: 'done', p: 1 }, topics: { state: 'done', p: 1 } }, log: [], ctrl };
  go('run');
  try {
    setStage({ stage: 'render', item: sh.clips.map((c) => c.id), name: sh.title, t: Date.now() });
    const music = await pickMusic();
    stepUpd('render', { state: 'act', note: '1/1' });
    const vids = listVideos();
    const res = await renderShort(sh, {
      analyses: new Map(Object.entries(AN)), videos: new Map(vids.map((v) => [vkey(v), v])), music, signal: ctrl.signal, preview: previewFrame, onLog: (m) => { log(m); plog(m); },
      style: { captions: S.captions, accent: S.accent, upper: S.upper, titleCard: S.titleCard, scale: autoScale(sh), look: S.look, signature: S.signature === 'none' ? '' : S.signature },
      fileName: 'KlipHvad_' + Date.now() + '.mp4', onProgress: (p) => stepUpd('render', { p }),
    });
    if (N && r.uri) N.deleteVideo(r.uri);
    r.clips.filter((c) => !sel.has(c.id)).forEach((c) => USED.delete(c.id.replace(/~\d+$/, ''))); ls.set('used', [...USED]);
    const rec = { ...sh, uri: res.uri, thumb: res.thumb, dur: res.dur, music: music ? music.name : 'müziksiz', created: Date.now() };
    RESULTS = RESULTS.map((x) => (x.id === r.id ? rec : x)); ls.set('results', RESULTS); setStage(null);
    running = null; go('detail', rec.id);
  } catch (e) { setStage(null); plog('Hata: ' + (e.stack || e.message)); log('Hata: ' + e.message); setTimeout(() => { running = null; go('detail', r.id); }, 3000); }
}
function pick(which) {
  if (N) N.pickFolder(which);
  else { // browser test
    const inp = h('input', { type: 'file', multiple: true, accept: 'video/*' });
    inp.onchange = () => { testFiles = [...inp.files].map((f) => ({ uri: 'file:' + f.name, name: f.name, size: f.size, mtime: f.lastModified, file: f })); render(); };
    inp.click();
  }
}
function toast(t) { const el = h('div', { class: 'toast' }, t); document.body.append(el); setTimeout(() => el.remove(), 1800); }

// ---------- router ----------
let arg = null;
function go(v, a) { view = v; arg = a; render(); window.scrollTo(0, 0); }
function render() {
  const titles = { settings: 'Ayarlar', run: 'Çalışıyor…', detail: 'Shorts', done: 'Sonuç', import: 'Hikâyeler içe aktarılıyor' };
  const body = view === 'home' ? home() : view === 'settings' ? settings() : view === 'run' ? runView() : view === 'done' ? doneView() : view === 'import' ? h('main', {}, h('section', { class: 'card', id: 'imp' }, h('div', { class: 'big' }, 'Zip açılıyor…'))) : detail(arg);
  app.replaceChildren(header(titles[view], view !== 'home'), body);
}

window.KH = {
  onPicked(key, uri) {
    if (key === 'folder') { toast('Klasör kaydedildi'); render(); maybeAuto(); }
    else if (key === 'file') { if (uri) runImport(uri); }
    else render();
  },
  onShared(n) { toast(n ? `${n} video eklendi ✓` : 'Video eklenemedi'); if (view === 'home') render(); },
  back() { if (view === 'home') return 'exit'; if (view === 'run') return 'stay'; go('home'); return 'stay'; },
  start, state: () => ({ AN, RESULTS, USED: [...USED], S }),
};

function maybeAuto() {
  if (!S.auto || running || (!folderName() && !listVideos().length)) return;
  const st = stats();
  if (!st.nNew) return;
  toast(`${st.nNew} yeni Reels bulundu — 3 sn sonra başlıyor`);
  autoTimer = setTimeout(() => start(false), 3000);
}

function recoverCrash() {
  const jc = N && N.takeCrash ? N.takeCrash() : '';
  const st = ls.get('stage', null);
  if (!st && !jc) return false;
  setStage(null);
  plog(`ÇÖKME: ${st ? st.stage + ' – ' + st.name : '?'} ${jc}`);
  const cr = ls.get('crashes', {}); const k = st ? st.stage : 'other'; cr[k] = (cr[k] || 0) + 1; ls.set('crashes', cr);
  let msg = 'Uygulama kapanmıştı, kaldığı yerden devam ediyor';
  if (st && st.stage === 'listen') {
    if (S.speed === 'quality') { S.speed = 'balanced'; msg = 'Bellek yetmedi → Dengeli moda geçtim'; }
    else { AN[st.item] = { key: st.item, name: st.name, bad: true, segs: [], rms: [], dur: 0 }; ls.set('an', AN); msg = `"${st.name}" atlandı (telefonu zorladı)`; }
  } else if (st && st.stage === 'render') {
    if ((st.item || []).length && (cr[k] || 0) >= 2) { (st.item || []).forEach((id) => SKIP.add(id)); ls.set('skip', [...SKIP]); msg = `"${st.name}" klibi atlandı`; }
    else if (S.scale > 0.67) { S.scale = 0.6667; msg = 'Bellek yetmedi → 720p kurguya geçtim'; }
    else if (S.scale > 0.5) { S.scale = 0.5; msg = 'Bellek yetmedi → 540p kurguya geçtim'; }
    else { (st.item || []).forEach((id) => SKIP.add(id)); ls.set('skip', [...SKIP]); msg = `"${st.name}" klibi atlandı`; }
  }
  saveS(); plog(msg);
  setTimeout(() => toast(msg), 600);
  return (cr[k] || 0) <= 4; // avoid endless crash loops
}
Promise.all(['900 82px Montserrat', '600 60px Jost', '500 112px Jost', 'italic 500 30px "Playfair Display"'].map((f) => document.fonts.load(f))).finally(() => {
  const resume = recoverCrash();
  render();
  if (resume && folderName()) { autoTimer = setTimeout(() => start(false), 3500); } else maybeAuto();
});
document.addEventListener('visibilitychange', () => { if (!document.hidden && view === 'home') { render(); maybeAuto(); } });
