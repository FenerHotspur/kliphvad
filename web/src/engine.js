// Analysis + selection engine: reads each Reel, transcribes Danish speech,
// groups Reels by topic and picks the most interesting parts for ~3-min Shorts.
import { Input, ALL_FORMATS, UrlSource, BlobSource, AudioBufferSink } from 'mediabunny';

export const mediaUrl = (uri) => location.origin + '/media?u=' + encodeURIComponent(uri);
export function sourceFor(v) {
  if (v.file) return new BlobSource(v.file);
  return new UrlSource(mediaUrl(v.uri));
}
export const vkey = (v) => v.uri + '|' + v.size + '|' + v.mtime;

// ---------- audio ----------
export async function decodeMono16k(track, maxDur) {
  const sink = new AudioBufferSink(track);
  const parts = [];
  for await (const { buffer, timestamp } of sink.buffers(0, maxDur)) parts.push({ buffer, timestamp });
  const end = parts.length ? Math.min(maxDur, Math.max(...parts.map((p) => p.timestamp + p.buffer.duration))) : 0;
  if (end <= 0.05) return new Float32Array(0);
  const ctx = new OfflineAudioContext(1, Math.ceil(end * 16000), 16000);
  for (const p of parts) {
    const s = ctx.createBufferSource(); s.buffer = p.buffer; s.connect(ctx.destination);
    if (p.timestamp < 0) s.start(0, -p.timestamp); else s.start(p.timestamp);
  }
  const out = await ctx.startRendering();
  return out.getChannelData(0).slice();
}

export function rms10(pcm) {
  const hop = 1600, n = Math.floor(pcm.length / hop), out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let s = 0; for (let j = i * hop; j < (i + 1) * hop; j++) s += pcm[j] * pcm[j];
    out[i] = Math.sqrt(s / hop);
  }
  return out;
}

const JUNK = /(undertekst|tekstet af|tekster af|danske tekster|subtitles by|amara\.org|www\.|\.dk\/|tak fordi du så|abonner)/i;
export function cleanSegs(chunks, dur, rms) {
  const segs = [];
  let last = '';
  for (const c of chunks || []) {
    let [s, e] = c.timestamp || [0, 0];
    const text = (c.text || '').trim();
    if (!text || JUNK.test(text)) continue;
    if (s == null) continue;
    if (e == null || e <= s) e = Math.min(dur, s + Math.max(1.5, text.length / 14));
    if (text === last) continue; // repetition loop
    // drop segments that sit in (near) silence – typical whisper hallucination
    if (rms && rms.length) {
      let mx = 0; for (let i = Math.floor(s * 10); i < Math.min(rms.length, Math.ceil(e * 10)); i++) mx = Math.max(mx, rms[i]);
      if (mx < 0.008) continue;
    }
    segs.push({ s: +s.toFixed(2), e: +Math.min(e, dur).toFixed(2), t: text });
    last = text;
  }
  return segs;
}

export async function probe(v) {
  const input = new Input({ source: sourceFor(v), formats: ALL_FORMATS });
  try {
    const dur = await input.computeDuration();
    const vt = await input.getPrimaryVideoTrack();
    const at = await input.getPrimaryAudioTrack();
    return { input, dur, w: vt ? vt.displayWidth : 0, h: vt ? vt.displayHeight : 0, vt, at };
  } catch (e) { input.dispose?.(); throw e; }
}

// Whole-file audio decode through Web Audio (separate from WebCodecs; robust on Android).
export async function fileBytes(v) {
  if (v.file) return await v.file.arrayBuffer();
  const r = await fetch(mediaUrl(v.uri));
  if (!r.ok) throw new Error('dosya okunamadı (' + r.status + ')');
  return await r.arrayBuffer();
}
export async function decodeFileAudio(v, rate, channels) {
  const buf = await fileBytes(v);
  const ctx = new OfflineAudioContext(channels, 1, rate);
  return await ctx.decodeAudioData(buf);
}
async function mono16kFromFile(v, maxDur) {
  const ab = await decodeFileAudio(v, 16000, 1);
  const n = Math.min(ab.length, Math.floor(maxDur * 16000));
  const out = new Float32Array(n);
  for (let c = 0; c < ab.numberOfChannels; c++) { const d = ab.getChannelData(c); for (let i = 0; i < n; i++) out[i] += d[i] / ab.numberOfChannels; }
  return out;
}

// Full analysis of one video. `transcribe(pcm)` returns {chunks}
export async function analyze(v, transcribe) {
  const p = await probe(v);
  try {
    if (!p.vt) throw new Error('video yok');
    const maxDur = Math.min(p.dur, 600);
    let pcm = new Float32Array(0), how = 'sessiz';
    if (p.at) {
      try { pcm = await mono16kFromFile(v, maxDur); how = 'webaudio'; }
      catch (e1) {
        try { pcm = await decodeMono16k(p.at, maxDur); how = 'webcodecs'; }
        catch (e2) { how = 'ses okunamadı: ' + e2.message; }
      }
    }
    const rms = rms10(pcm);
    let segs = [];
    const loud = rms.reduce((a, b) => Math.max(a, b), 0);
    if (pcm.length > 16000 && loud > 0.01 && transcribe) {
      const out = await transcribe(pcm);
      segs = cleanSegs(out.chunks, p.dur, rms);
    }
    return {
      key: vkey(v), uri: v.uri, name: v.name, mtime: v.mtime, dur: +p.dur.toFixed(2), w: p.w, h: p.h,
      segs, rms: Array.from(rms, (x) => Math.round(x * 1000) / 1000), how, noAsr: !transcribe,
    };
  } finally { p.input.dispose?.(); }
}

// ---------- text ----------
const STOP = new Set(('og i jeg det at en den til er som på de med han af for ikke der var mig sig men et har om vi min havde ham hun nu over da fra du ud sin dem os op man hans hvor eller hvad skal selv her alle vil blev kunne ind når være dog noget ville jo deres efter ned skulle denne end dette mit også under have dig anden hende mine alt meget sit sine vor mod disse hvis din nogle hos blive mange ad bliver hendes været thi jer sådan så bare lige ja nej okay ok altså også rigtig godt godt kan få går gør sige siger synes tror ved kommer lidt mere jo nok vel hvordan hvorfor hej tak altid aldrig rigtigt virkelig faktisk egentlig måske helt hele bare lige dét the and you that this what yeah oh uh um øh æh mm hmm haha').split(' '));
export function tokens(text) {
  return (text.toLowerCase().match(/[a-zæøåéü]+/g) || [])
    .filter((w) => w.length > 2 && !STOP.has(w))
    .map((w) => w.replace(/(erne|ene|ernes|erne|ens|ets|er|en|et|e|s)$/, '') || w)
    .filter((w) => w.length > 2);
}

const HOOK = /\b(hvorfor|hvad|hvem|hvordan|aldrig|altid|vildt|sindssyg|utrolig|hemmelig|bedste|værste|første|sidste|gratis|kroner|kr\.|dyr|billig|danmark|dansk|danske|københavn|ingen|alle|wow|seriøst|haha|griner|verdens|mest|top|fakta|vidste)\b/gi;

// ---------- moments ----------
function rmsStats(rms, s, e) {
  let sum = 0, n = 0, mx = 0;
  for (let i = Math.floor(s * 10); i < Math.min(rms.length, Math.ceil(e * 10)); i++) { sum += rms[i]; n++; mx = Math.max(mx, rms[i]); }
  const mean = n ? sum / n : 0;
  let v = 0; for (let i = Math.floor(s * 10); i < Math.min(rms.length, Math.ceil(e * 10)); i++) v += (rms[i] - mean) ** 2;
  return { mean, max: mx, std: n ? Math.sqrt(v / n) : 0 };
}
function activeSpan(a) { // trim silence at edges using rms
  const r = a.rms, thr = Math.max(0.01, (r.reduce((x, y) => Math.max(x, y), 0)) * 0.12);
  let i = 0, j = r.length - 1;
  while (i < r.length && r[i] < thr) i++;
  while (j > i && r[j] < thr) j--;
  if (i >= j) return [0, a.dur];
  return [Math.max(0, i / 10 - 0.3), Math.min(a.dur, (j + 1) / 10 + 0.4)];
}

export function momentsOf(a) {
  const segs = a.segs;
  const ms = [];
  const mk = (s, e, ss) => {
    s = Math.max(0, s); e = Math.min(a.dur, e);
    const text = ss.map((x) => x.t).join(' ');
    return { id: a.key + '@' + s.toFixed(1), key: a.key, uri: a.uri, name: a.name, s, e, text, segs: ss, speech: ss.length > 0 };
  };
  if (!segs.length) {
    const [s, e] = activeSpan(a);
    if (e - s > 2) {
      if (e - s <= (a.noAsr ? 75 : 40)) ms.push(mk(s, e, []));
      else for (let t = s; t + 6 < e; t += 20) ms.push(mk(t, Math.min(e, t + 20), []));
    }
    return ms;
  }
  const first = segs[0].s, last = segs[segs.length - 1].e;
  if (a.dur <= 75 && last - first <= 70) {
    // A Reel is usually one complete mini-story: keep it whole, minus dead air.
    const [as, ae] = activeSpan(a);
    ms.push(mk(Math.min(first - 0.25, as), Math.max(last + 0.35, Math.min(ae, last + 1.5)), segs));
    return ms;
  }
  let cur = [];
  const flush = () => { if (cur.length) { ms.push(mk(cur[0].s - 0.2, cur[cur.length - 1].e + 0.3, cur)); cur = []; } };
  for (const sg of segs) {
    if (cur.length) {
      const gap = sg.s - cur[cur.length - 1].e, len = sg.e - cur[0].s;
      const endSentence = /[.!?]$/.test(cur[cur.length - 1].t);
      if (gap > 1.2 || len > 30 || (len > 14 && endSentence)) flush();
    }
    cur.push(sg);
  }
  flush();
  // merge too-short moments into neighbours
  for (let i = 0; i < ms.length; i++) {
    if (ms[i].e - ms[i].s < 4 && ms.length > 1) {
      const j = i > 0 ? i - 1 : i + 1;
      const a1 = ms[Math.min(i, j)], b1 = ms[Math.max(i, j)];
      const merged = mk(a1.s, b1.e, [...a1.segs, ...b1.segs]);
      ms.splice(Math.min(i, j), 2, merged); i = -1;
    }
  }
  return ms;
}

export function scoreMoment(m, a) {
  const d = m.e - m.s;
  const st = rmsStats(a.rms, m.s, m.e);
  const words = m.text.split(/\s+/).filter(Boolean).length;
  const wps = words / Math.max(1, d);
  let sc = 0;
  sc += Math.min(1, st.mean / 0.08) * 1.2; // loudness/energy
  sc += Math.min(1, st.std / 0.05) * 1.0; // dynamics (reactions, laughs)
  if (m.speech) sc += wps > 1.2 && wps < 4.2 ? 1.2 : 0.4; // conversational density
  sc += Math.min(1.5, (m.text.match(/[?!]/g) || []).length * 0.35);
  sc += Math.min(1.6, (m.text.match(HOOK) || []).length * 0.3);
  sc += d >= 6 && d <= 45 ? 0.8 : d < 6 ? -0.5 : -0.3; // sweet spot length
  if (m.segs.length && /[.!?]$/.test(m.segs[m.segs.length - 1].t)) sc += 0.3; // ends cleanly
  // hook power = something happens in the first 3 seconds
  const first = m.segs.filter((x) => x.s < m.s + 3.5).map((x) => x.t).join(' ');
  const hook = (first.match(HOOK) || []).length * 0.6 + (/[?!]/.test(first) ? 0.6 : 0) + Math.min(1, rmsStats(a.rms, m.s, m.s + 3).mean / 0.08);
  return { score: +sc.toFixed(3), hook: +hook.toFixed(3) };
}

// ---------- topic grouping (TF-IDF + average-link clustering) ----------
const NAME_JUNK = new Set(['storysaver', 'net', 'video', 'videos', 'reel', 'reels', 'story', 'stories', 'igtv', 'instagram', 'insta', 'snapsave', 'download', 'kaynak', 'paylasim', 'mp4', 'mov', 'copy', 'kopi']);
// account / file-name hints: help grouping (same account → same topic) but never used in titles
function nameTokens(name) {
  return ((name || '').replace(/\.[^.]+$/, '').split(/[^A-Za-zæøåÆØÅ]+/))
    .filter((w) => w.length >= 4 && w.length <= 24 && !NAME_JUNK.has(w.toLowerCase()) && !/[a-z][A-Z]/.test(w))
    .map((w) => 'acct:' + w.toLowerCase());
}
function vecs(analyses) {
  const docs = analyses.map((a) => [...tokens(a.segs.map((s) => s.t).join(' ')), ...nameTokens(a.name)]);
  const df = new Map();
  docs.forEach((d) => new Set(d).forEach((w) => df.set(w, (df.get(w) || 0) + 1)));
  const N = docs.length;
  return docs.map((d) => {
    const tf = new Map(); d.forEach((w) => tf.set(w, (tf.get(w) || 0) + 1));
    const v = new Map(); let norm = 0;
    tf.forEach((c, w) => { const x = (1 + Math.log(c)) * Math.log(1 + N / (df.get(w))); if ((df.get(w) || 0) >= 1) { v.set(w, x); norm += x * x; } });
    norm = Math.sqrt(norm) || 1; v.forEach((x, w) => v.set(w, x / norm));
    return v;
  });
}
const cos = (a, b) => { let s = 0; const [x, y] = a.size < b.size ? [a, b] : [b, a]; x.forEach((v, k) => { const u = y.get(k); if (u) s += v * u; }); return s; };

export function groupTopics(analyses, threshold = 0.07) {
  const V = vecs(analyses);
  let cl = analyses.map((a, i) => ({ idx: [i] }));
  const sim = (A, B) => { let s = 0; for (const i of A.idx) for (const j of B.idx) s += cos(V[i], V[j]); return s / (A.idx.length * B.idx.length); };
  for (;;) {
    let best = -1, bi = -1, bj = -1;
    for (let i = 0; i < cl.length; i++) for (let j = i + 1; j < cl.length; j++) {
      const s = sim(cl[i], cl[j]); if (s > best) { best = s; bi = i; bj = j; }
    }
    if (best < threshold || bi < 0) break;
    cl[bi] = { idx: [...cl[bi].idx, ...cl[bj].idx] }; cl.splice(bj, 1);
  }
  return cl.map((c) => {
    const kw = new Map();
    c.idx.forEach((i) => V[i].forEach((x, w) => kw.set(w, (kw.get(w) || 0) + x)));
    const keywords = [...kw.entries()].filter((x) => !x[0].startsWith('acct:')).sort((a, b) => b[1] - a[1]).slice(0, 5).map((x) => x[0]);
    return { members: c.idx.map((i) => analyses[i]), keywords };
  });
}

// pretty keyword back to a real word from transcripts
function displayWord(stem, members) {
  const re = new RegExp('\\b(' + stem.replace(/[^a-zæøå]/g, '') + '[a-zæøå]*)', 'i');
  for (const a of members) for (const s of a.segs) { const m = s.t.match(re); if (m) return m[1]; }
  return stem;
}
const cap = (w) => w.charAt(0).toUpperCase() + w.slice(1);

function titleFor(group, n, r) {
  const k0 = group.keywords.map((s) => displayWord(s, group.members)).filter(Boolean);
  const tag = (k0[0] || 'København').toUpperCase();
  const t = titleFor0(group, n, r);
  return { ...t, tag };
}
function titleFor0(group, n, r) {
  const k = group.keywords.map((s) => displayWord(s, group.members)).filter(Boolean);
  if (!k.length) return { title: pick(r, ['Hverdag i Danmark', 'Øjeblikke fra København', 'Livet i København', 'Gaderne i København']), tags: ['#shorts', '#danmark', '#københavn'] };
  const K = cap(k[0]), K2 = k[1] ? cap(k[1]) : null;
  const t = pick(r, [
    `${K} i København`, `Danskerne om ${k[0]}`, `${K}${K2 ? ' & ' + K2 : ''} i Danmark`,
    `${K} på dansk`, `Hverdag og ${k[0]}`, `Hvad mener danskerne om ${k[0]}?`,
  ]);
  return { title: t, tags: ['#shorts', '#danmark', ...k.slice(0, 3).map((w) => '#' + w.toLowerCase().replace(/[^a-zæøå0-9]/g, ''))] };
}
function pick(r, arr) { return arr[Math.floor(r() * arr.length)]; }

// Cut a moment down to fit `max` seconds at a segment boundary.
function trimTo(m, max) {
  if (m.e - m.s <= max) return m;
  if (!m.segs.length) return { ...m, e: m.s + max };
  const keep = [];
  for (const s of m.segs) { if (s.e + 0.3 - m.s <= max) keep.push(s); else break; }
  if (!keep.length) return null;
  return { ...m, e: keep[keep.length - 1].e + 0.3, segs: keep, text: keep.map((x) => x.t).join(' '), id: m.id + '~' + max.toFixed(0) };
}

// ---------- build Shorts ----------
// opts: {target: seconds (<=180), minLen, used:Set(momentIds), seed}
export function planShorts(analyses, opts) {
  const target = Math.min(179, opts.target || 178), minLen = opts.minLen || Math.min(45, target * 0.6);
  let seed = opts.seed || Date.now();
  const r = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const byKey = new Map(analyses.map((a) => [a.key, a]));
  const groups = groupTopics(analyses, opts.threshold);
  const moments = (g) => g.members.flatMap((a) => momentsOf(a).map((m) => ({ ...m, ...scoreMoment(m, a) })))
    .filter((m) => !opts.used.has(m.id));

  const shorts = [];
  const leftovers = [];
  const build = (pool, group) => {
    pool = pool.slice().sort((a, b) => b.score - a.score);
    while (pool.length) {
      const total = pool.reduce((s, m) => s + (m.e - m.s), 0);
      if (total < minLen) break;
      // hook: strongest opening among the good half
      const cand = pool.slice(0, Math.max(2, Math.ceil(pool.length / 2)));
      const hook = cand.reduce((b, m) => (m.hook + m.score * 0.3 > b.hook + b.score * 0.3 ? m : b), cand[0]);
      const picked = [hook]; let dur = hook.e - hook.s;
      if (dur > target) { const t = trimTo(hook, target); picked[0] = t || { ...hook, e: hook.s + target }; dur = picked[0].e - picked[0].s; }
      const perVideo = new Map([[hook.key, 1]]);
      for (const m of pool) {
        if (m === hook) continue;
        const d = m.e - m.s;
        if ((perVideo.get(m.key) || 0) >= 3) continue;
        if (dur + d <= target) { picked.push(m); dur += d; perVideo.set(m.key, (perVideo.get(m.key) || 0) + 1); }
        else if (target - dur > 8) { const t = trimTo(m, target - dur); if (t && t.e - t.s >= 5) { picked.push(t); dur += t.e - t.s; } }
        if (target - dur < 3) break;
      }
      if (dur < minLen) break;
      // order: hook first, best remaining as closer, rest keep same-video chronology
      const rest = picked.slice(1);
      let closer = null;
      if (rest.length > 1) { closer = rest.reduce((b, m) => (m.score > b.score ? m : b), rest[0]); rest.splice(rest.indexOf(closer), 1); }
      rest.sort((a, b) => (a.key === b.key ? a.s - b.s : (b.score - a.score)));
      const ordered = [picked[0], ...rest, ...(closer ? [closer] : [])];
      const ids = new Set(picked.map((m) => m.id.replace(/~\d+$/, '')));
      pool = pool.filter((m) => !ids.has(m.id));
      const nVid = new Set(ordered.map((m) => m.key)).size;
      const meta = titleFor(group, nVid, r);
      shorts.push({
        id: 's' + Date.now().toString(36) + shorts.length,
        title: meta.title, tags: meta.tags, keywords: group.keywords, tag: meta.tag,
        clips: ordered.map((m) => ({
          id: m.id, key: m.key, uri: m.uri, name: m.name, s: +m.s.toFixed(2), e: +m.e.toFixed(2),
          text: m.text, score: m.score, speech: m.speech,
          w: byKey.get(m.key).w, h: byKey.get(m.key).h,
        })),
        dur: +dur.toFixed(1),
      });
    }
    return pool;
  };
  for (const g of groups.sort((a, b) => b.members.length - a.members.length)) {
    const rest = build(moments(g), g);
    leftovers.push(...rest.map((m) => ({ m, g })));
  }
  if (leftovers.length) {
    const g = { members: [...new Set(leftovers.map((x) => x.g.members).flat())], keywords: [] };
    build(leftovers.map((x) => x.m), g);
  }
  return { shorts, groups: groups.map((g) => ({ keywords: g.keywords, n: g.members.length })) };
}

// word timings for captions (proportional inside each segment)
export function captionWords(clip, analysis) {
  const out = [];
  for (const sg of analysis.segs) {
    if (sg.e < clip.s || sg.s > clip.e) continue;
    const ws = sg.t.split(/\s+/).filter(Boolean);
    const tot = ws.reduce((a, w) => a + w.length + 1, 0);
    let t = sg.s;
    for (const w of ws) {
      const d = (sg.e - sg.s) * (w.length + 1) / tot;
      if (t + d > clip.s && t < clip.e) out.push({ w, s: t - clip.s, e: t + d - clip.s });
      t += d;
    }
  }
  return out;
}

// ---------- Quik-style beat-synced montage (no AI needed) ----------
// Picks the liveliest windows of every video and cuts them on the music's beat grid.
export function planMontage(analyses, { used, bpm = 110, target = 178, seed = Date.now(), minLen = 12 }) {
  const beat = 60 / bpm;
  let L = beat * 4; if (L < 1.8) L = beat * 8; if (L > 4.2) L = beat * 2;
  const vids = analyses.filter((a) => !a.bad && a.dur >= 1).sort((a, b) => (a.mtime || 0) - (b.mtime || 0));
  const pool = [];
  for (const a of vids) {
    const r = a.rms || [];
    const win = (s, e) => { let sum = 0, n = 0, mx = 0; for (let i = Math.floor(s * 10); i < Math.min(r.length, Math.ceil(e * 10)); i++) { sum += r[i]; n++; mx = Math.max(mx, r[i]); } return n ? sum / n + mx * 0.5 : 0.01; };
    if (a.dur < L + 0.3) {
      const n = Math.max(2, Math.floor((a.dur - 0.2) / beat)); const len = Math.min(a.dur - 0.1, n * beat);
      if (len >= 1) pool.push({ a, s: 0.05, e: 0.05 + len, sc: win(0, len) });
      continue;
    }
    const cands = [];
    for (let t = 0.2; t + L <= a.dur - 0.1; t += L / 2) cands.push({ a, s: t, e: t + L, sc: win(t, t + L) });
    cands.sort((x, y) => y.sc - x.sc);
    const want = Math.max(1, Math.ceil(a.dur / (L * 1.6))), got = [];
    for (const c of cands) { if (got.length >= want) break; if (got.every((g) => c.e <= g.s || c.s >= g.e)) got.push(c); }
    pool.push(...got);
  }
  // anything overlapping an already-used piece of the same video is off limits
  const usedR = new Map();
  for (const id of used) {
    const mm = /^(.*)@m([\d.]+)-([\d.]+)$/.exec(id); if (!mm) continue;
    if (!usedR.has(mm[1])) usedR.set(mm[1], []); usedR.get(mm[1]).push([+mm[2], +mm[3]]);
  }
  const fresh = pool.map((m) => ({ ...m, id: m.a.key + '@m' + m.s.toFixed(2) + '-' + m.e.toFixed(2) }))
    .filter((m) => !(usedR.get(m.a.key) || []).some(([s0, e0]) => m.s < e0 - 0.05 && m.e > s0 + 0.05));
  if (fresh.length < 3) return null;
  // best moment opens the video, the rest follow in the order they were filmed
  const hook = fresh.reduce((b, m) => (m.sc > b.sc ? m : b), fresh[0]);
  const rest = fresh.filter((m) => m !== hook).sort((x, y) => (x.a.mtime || 0) - (y.a.mtime || 0) || x.s - y.s);
  const clips = []; let dur = 0;
  for (const m of [hook, ...rest]) { const d = m.e - m.s; if (dur + d > Math.min(179, target)) break; clips.push(m); dur += d; }
  if (dur < minLen) return null;
  let r = seed >>> 0; const rnd = () => ((r = (r * 1664525 + 1013904223) >>> 0) / 4294967296);
  const titles = ['Øjeblikke fra København', 'Livet i København', 'København i bevægelse', 'Gaderne i København', 'En dag i København', 'Hverdag i Danmark'];
  return {
    id: 's' + Date.now().toString(36), title: titles[Math.floor(rnd() * titles.length)], tag: 'KØBENHAVN',
    tags: ['#shorts', '#københavn', '#danmark', '#copenhagen'], keywords: [],
    clips: clips.map((m) => ({ id: m.id, key: m.a.key, uri: m.a.uri, name: m.a.name, s: +m.s.toFixed(3), e: +m.e.toFixed(3), text: '', score: m.sc, speech: false, montage: true, w: m.a.w, h: m.a.h })),
    dur: +dur.toFixed(1),
  };
}
