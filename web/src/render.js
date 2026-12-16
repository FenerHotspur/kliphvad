// Renders a planned Short to a 1080x1920 MP4 with WebCodecs (hardware encoder on the phone).
import {
  Input, ALL_FORMATS, CanvasSink, VideoSampleSink, AudioBufferSink, Output, Mp4OutputFormat, StreamTarget,
  CanvasSource, AudioBufferSource, getFirstEncodableVideoCodec, getFirstEncodableAudioCodec,
} from 'mediabunny';
import { sourceFor, captionWords, decodeFileAudio } from './engine.js';
import { scheduleSong } from './music.js';

export const W = 1080, H = 1920, SR = 48000;

// ---------- captions ----------
function chunkWords(words) {
  const groups = []; let cur = [];
  for (const w of words) {
    const len = cur.reduce((a, x) => a + x.w.length + 1, 0);
    const gap = cur.length ? w.s - cur[cur.length - 1].e : 0;
    if (cur.length && (cur.length >= 3 || len + w.w.length > 16 || gap > 0.6 || /[.!?,]$/.test(cur[cur.length - 1].w))) { groups.push(cur); cur = []; }
    cur.push(w);
  }
  if (cur.length) groups.push(cur);
  return groups.map((g) => ({ words: g, s: g[0].s, e: g[g.length - 1].e }));
}

function drawCaption(ctx, g, t, style) {
  if (!g) return;
  const size = 82;
  ctx.save();
  ctx.font = `900 ${size}px Montserrat, Arial Black, sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  const words = g.words.map((w) => (style.upper ? w.w.toUpperCase() : w.w));
  const space = size * 0.28;
  const widths = words.map((w) => ctx.measureText(w).width);
  // wrap into max 2 lines of width <= 900
  const lines = [[]]; let lw = 0;
  words.forEach((w, i) => {
    if (lw + widths[i] > 900 && lines[lines.length - 1].length) { lines.push([]); lw = 0; }
    lines[lines.length - 1].push(i); lw += widths[i] + space;
  });
  const y0 = H * 0.70 - (lines.length - 1) * size * 0.6;
  const pop = 1;
  lines.forEach((ln, li) => {
    const total = ln.reduce((a, i) => a + widths[i], 0) + space * (ln.length - 1);
    let x = (W - total) / 2;
    const y = y0 + li * size * 1.2;
    for (const i of ln) {
      const w = g.words[i];
      const active = t >= w.s && t < w.e + 0.05;
      ctx.save();
      const sc = (active ? 1.08 : 1) * (0.9 + 0.1 * pop);
      ctx.translate(x + widths[i] / 2, y); ctx.scale(sc, sc);
      ctx.lineWidth = 16; ctx.strokeStyle = 'rgba(0,0,0,0.92)';
      ctx.shadowColor = 'rgba(0,0,0,0.45)'; ctx.shadowBlur = 18; ctx.shadowOffsetY = 6;
      ctx.strokeText(words[i], -widths[i] / 2, 0);
      ctx.shadowColor = 'transparent';
      ctx.fillStyle = active ? style.accent : '#FFFFFF';
      ctx.fillText(words[i], -widths[i] / 2, 0);
      ctx.restore();
      x += widths[i] + space;
    }
  });
  ctx.restore();
}

function drawTitle(ctx, text, t) {
  const a = 1;
  ctx.save();
  ctx.globalAlpha = a;
  ctx.font = '800 54px Montserrat, Arial Black, sans-serif';
  ctx.textBaseline = 'middle';
  let s = text; while (ctx.measureText(s).width > 880 && s.length > 8) s = s.slice(0, -2);
  if (s !== text) s = s.trim() + '…';
  const tw = ctx.measureText(s).width, pw = tw + 70, ph = 96, x = (W - pw) / 2, y = 250 - (1 - a) * 30;
  ctx.fillStyle = 'rgba(255,255,255,0.96)';
  ctx.beginPath(); ctx.roundRect(x, y, pw, ph, 48); ctx.fill();
  ctx.fillStyle = '#0B0B0F'; ctx.fillText(s, x + 35, y + ph / 2 + 2);
  ctx.restore();
}

// ---------- natural (channel) style ----------
const SMALL = new Set(['i', 'in', 'om', 'og', 'på', 'af', 'til', 'en', 'et', 'the', 'of', 'at', 'after', 'med', 'for', 'fra', 'er', 'det', 'den', 'de', '&', '–', '-', '|']);
function chunkSentences(words) {
  const groups = []; let cur = [];
  for (const w of words) {
    const len = cur.reduce((a, x) => a + x.w.length + 1, 0);
    const gap = cur.length ? w.s - cur[cur.length - 1].e : 0;
    if (cur.length && (cur.length >= 9 || len + w.w.length > 46 || gap > 0.7 || /[.!?]$/.test(cur[cur.length - 1].w))) {
      const carry = [];
      while (cur.length > 2 && SMALL.has(cur[cur.length - 1].w.toLowerCase().replace(/[^a-zæøå&]/g, ''))) carry.unshift(cur.pop());
      groups.push(cur); cur = carry;
    }
    cur.push(w);
  }
  if (cur.length) groups.push(cur);
  return groups.map((g) => ({ words: g, s: g[0].s, e: g[g.length - 1].e }));
}
function shade(ctx, y0) {
  const g = ctx.createLinearGradient(0, y0, 0, H);
  g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,0.5)');
  ctx.fillStyle = g; ctx.fillRect(0, y0, W, H - y0);
}
function paintCaptionNatural(ctx, g) {
  const text = g.words.map((w) => w.w).join(' ');
  ctx.save();
  ctx.font = '600 60px Jost, Montserrat, sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  const words = text.split(' '), lines = ['']; 
  for (const w of words) { const t2 = (lines[lines.length - 1] + ' ' + w).trim(); if (ctx.measureText(t2).width > 900 && lines[lines.length - 1]) lines.push(w); else lines[lines.length - 1] = t2; }
  ctx.shadowColor = 'rgba(0,0,0,0.6)'; ctx.shadowBlur = 24; ctx.shadowOffsetY = 3;
  ctx.fillStyle = '#FFFFFF';
  const y0 = H * 0.80 - (lines.length - 1) * 38;
  lines.forEach((l, i) => ctx.fillText(l, W / 2, y0 + i * 76));
  ctx.restore();
}
function drawSignature(ctx, sig, tag) {
  if (!sig) return;
  ctx.save();
  ctx.font = 'italic 500 30px "Playfair Display", Georgia, serif';
  try { ctx.letterSpacing = '5px'; } catch {}
  ctx.textBaseline = 'top';
  ctx.shadowColor = 'rgba(0,0,0,0.55)'; ctx.shadowBlur = 14;
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  ctx.fillText((sig + (tag ? ' | ' + tag : '')).toUpperCase(), 64, 120);
  ctx.restore();
}
function paintEditorialTitle(ctx, title) {
  const a = 1;
  const words = title.replace(/[\u{1F1E6}-\u{1F1FF}\u{1F300}-\u{1FAFF}]/gu, '').replace(/[|:–]+/g, ' ').split(/\s+/).filter(Boolean).slice(0, 7);
  ctx.save();
  ctx.globalAlpha = a;
  ctx.textBaseline = 'alphabetic';
  ctx.shadowColor = 'rgba(0,0,0,0.55)'; ctx.shadowBlur = 30; ctx.shadowOffsetY = 4;
  ctx.fillStyle = '#fff';
  const parts = words.map((w) => { const small = SMALL.has(w.toLowerCase()); return { w: small ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1), small }; });
  const font = (p) => (p.small ? '500 46px Jost, sans-serif' : '500 112px Jost, sans-serif');
  // greedy lines within 920px
  const lines = [[]]; let lw = 0;
  for (const p of parts) { ctx.font = font(p); const w = ctx.measureText(p.w).width + 26; if (lw + w > 940 && lines[lines.length - 1].length) { lines.push([]); lw = 0; } lines[lines.length - 1].push({ ...p, wd: w }); lw += w; }
  let y = H * 0.44 - (lines.length - 1) * 60 + (1 - a) * 20;
  for (const ln of lines) {
    const tw = ln.reduce((s2, p) => s2 + p.wd, 0) - 26; let x = (W - tw) / 2;
    for (const p of ln) { ctx.font = font(p); ctx.fillText(p.w, x, p.small ? y - 34 : y); x += p.wd; }
    y += 124;
  }
  ctx.restore();
}

// ---------- frame ----------
const bgCanvas = new OffscreenCanvas(54, 96);
const bgCtx = bgCanvas.getContext('2d');
function drawFrame(ctx, src, clipT, clipDur, clipIdx, k) {
  ctx.setTransform(k, 0, 0, k, 0, 0);
  const sw = src.displayWidth || src.width, sh = src.displayHeight || src.height;
  const put = (c, x, y, w, h) => (src.draw ? src.draw(c, x, y, w, h) : c.drawImage(src, x, y, w, h));
  const ar = sw / sh;
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
  const zoomDir = clipIdx % 2 ? -1 : 1;
  const z = drawFrame.natural ? 1 : 1.0 + 0.045 * (zoomDir > 0 ? clipT / clipDur : 1 - clipT / clipDur);
  if (Math.abs(ar - 9 / 16) < 0.09) {
    // cover crop + gentle zoom
    const s = Math.max(W / sw, H / sh) * z;
    put(ctx, (W - sw * s) / 2, (H - sh * s) / 2, sw * s, sh * s);
  } else {
    // blurred fill background + full frame in the middle
    const bs = Math.max(54 / sw, 96 / sh);
    put(bgCtx, (54 - sw * bs) / 2, (96 - sh * bs) / 2, sw * bs, sh * bs);
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bgCanvas, -40, -70, W + 80, H + 140);
    ctx.fillStyle = 'rgba(0,0,0,0.38)'; ctx.fillRect(0, 0, W, H);
    const s = Math.min(W / sw, H / sh) * (1 + (z - 1) * 0.5);
    put(ctx, (W - sw * s) / 2, (H - sh * s) / 2 - 60, sw * s, sh * s);
  }
}

// Text with blurred shadows is expensive: paint each overlay once, then just blit it.
function makeOverlays(CW, CH, k) {
  const cache = new Map();
  return (key, paint) => {
    let c = cache.get(key);
    if (!c) {
      if (cache.size > 40) cache.delete(cache.keys().next().value);
      c = new OffscreenCanvas(CW, CH); const x = c.getContext('2d');
      x.setTransform(k, 0, 0, k, 0, 0); paint(x); cache.set(key, c);
    }
    return c;
  };
}
function blit(ctx, ov, alpha) {
  if (alpha <= 0.01) return;
  ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = Math.min(1, alpha); ctx.drawImage(ov, 0, 0); ctx.restore();
}

// ---------- audio for one clip (voice + music) ----------
async function clipAudio(at, clip, tOut, totalDur, music, full) {
  const len = clip.e - clip.s, N = Math.max(1, Math.round(len * SR));
  const ctx = new OfflineAudioContext(2, N, SR);
  const voice = ctx.createGain();
  const vlev = clip.montage ? 0.35 : 1;
  // de-click fades at cut points
  voice.gain.setValueAtTime(0, 0); voice.gain.linearRampToValueAtTime(vlev, 0.015);
  voice.gain.setValueAtTime(vlev, Math.max(0.02, len - 0.025)); voice.gain.linearRampToValueAtTime(0, len);
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -20; comp.ratio.value = 3; comp.attack.value = 0.005; comp.release.value = 0.2;
  const master = ctx.createGain(); master.gain.value = 1;
  voice.connect(comp).connect(master).connect(ctx.destination);
  if (full) {
    const s = ctx.createBufferSource(); s.buffer = full; s.connect(voice); s.start(0, Math.min(clip.s, full.duration));
  } else if (at) {
    const sink = new AudioBufferSink(at);
    for await (const { buffer, timestamp } of sink.buffers(clip.s, clip.e)) {
      const s = ctx.createBufferSource(); s.buffer = buffer; s.connect(voice);
      const when = timestamp - clip.s;
      if (when < 0) s.start(0, -when); else s.start(when);
    }
  }
  if (music) {
    const mg = ctx.createGain();
    const lvl = clip.montage ? 0.8 : clip.speech ? music.duck : music.full;
    // global fade in/out of the music bed
    const fadeIn = (t) => Math.min(1, (tOut + t) / 1.2), fadeOut = (t) => Math.min(1, Math.max(0, (totalDur - (tOut + t)) / 1.8));
    const g = (t) => lvl * fadeIn(t) * fadeOut(t);
    mg.gain.setValueAtTime(g(0), 0);
    const pts = [len];
    if (tOut < 1.2 && 1.2 - tOut < len) pts.push(1.2 - tOut);
    const fo = totalDur - 1.8 - tOut; if (fo > 0 && fo < len) pts.push(fo);
    pts.sort((x, y) => x - y).forEach((p) => mg.gain.linearRampToValueAtTime(g(p), p));
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = clip.speech && !clip.montage ? 5000 : 16000;
    mg.connect(lp).connect(ctx.destination);
    if (music.buffer) {
      const b = music.buffer, off = (music.offset + tOut) % b.duration;
      const s = ctx.createBufferSource(); s.buffer = b; s.loop = true; s.connect(mg); s.start(0, off);
    } else {
      scheduleSong(ctx, mg, music.song, tOut, len);
    }
  }
  return ctx.startRendering();
}

// ---------- writer ----------
export function makeWriter(name) {
  const N = window.Native;
  if (N && N.writeBytes) {
    const id = N.openOutput(name);
    if (id < 0) throw new Error('Dosya yazılamadı');
    return {
      stream: new WritableStream({ async write(ch) { if (!(await N.writeBytes(id, ch.position, ch.data))) throw new Error('Yazma hatası'); } }),
      finish: (keep) => N.closeOutput(id, keep),
    };
  }
  if (N && N.openOutput) {
    const id = N.openOutput(name);
    if (id < 0) throw new Error('Galeriye yazılamadı');
    const toB64 = (u8) => new Promise((res, rej) => {
      const fr = new FileReader();
      fr.onload = () => res(String(fr.result).slice(String(fr.result).indexOf(',') + 1));
      fr.onerror = rej; fr.readAsDataURL(new Blob([u8]));
    });
    return {
      stream: new WritableStream({
        async write(ch) {
          const b64 = await toB64(ch.data);
          if (!N.write(id, ch.position, b64)) throw new Error('Yazma hatası');
        },
      }),
      finish: (keep) => N.closeOutput(id, keep),
    };
  }
  // browser fallback (testing): assemble in memory
  const parts = [];
  return {
    stream: new WritableStream({ write(ch) { parts.push({ p: ch.position, d: ch.data.slice() }); } }),
    finish: (keep) => {
      if (!keep) return '';
      const size = parts.reduce((m, x) => Math.max(m, x.p + x.d.length), 0);
      const all = new Uint8Array(size); for (const x of parts) all.set(x.d, x.p);
      return URL.createObjectURL(new Blob([all], { type: 'video/mp4' }));
    },
  };
}

// ---------- main ----------
// short: plan entry; analyses: Map key->analysis; videos: Map key->video ref ({uri}|{file})
export async function renderShort(short, { analyses, videos, music, style, preview, onProgress, signal, fileName, onLog, onClip }) {
  const k = style.scale || 1;
  const CW = Math.round(W * k / 2) * 2, CH = Math.round(H * k / 2) * 2;
  const bitrate = Math.max(3e6, Math.round(8e6 * k * k));
  const canvas = new OffscreenCanvas(CW, CH);
  const ov = makeOverlays(CW, CH, k);
  const ctx = canvas.getContext('2d', { alpha: false });
  const vcodec = await getFirstEncodableVideoCodec(['avc', 'hevc', 'vp9', 'av1'], { width: CW, height: CH, bitrate });
  const acodec = await getFirstEncodableAudioCodec(['aac', 'opus'], { numberOfChannels: 2, sampleRate: SR, bitrate: 192e3 });
  if (!vcodec) throw new Error('Bu telefonda video kodlayıcı bulunamadı');
  const writer = makeWriter(fileName);
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target: new StreamTarget(writer.stream, { chunked: true, chunkSize: 2 ** 21 }) });
  const vsrc = new CanvasSource(canvas, { codec: vcodec, bitrate, keyFrameInterval: 2, latencyMode: 'quality' });
  output.addVideoTrack(vsrc, { frameRate: 30 });
  let asrc = null;
  if (acodec) { asrc = new AudioBufferSource({ codec: acodec, bitrate: 192e3 }); output.addAudioTrack(asrc); }
  await output.start();

  const total = short.clips.reduce((a, c) => a + (c.e - c.s), 0);
  let tOut = 0, thumb = null, ok = false;
  try {
    for (let ci = 0; ci < short.clips.length; ci++) {
      const clip = short.clips[ci];
      if (signal && signal.aborted) throw new Error('İptal edildi');
      const a = analyses.get(clip.key);
      const input = new Input({ source: sourceFor(videos.get(clip.key) || { uri: clip.uri }), formats: ALL_FORMATS });
      try {
        const vt = await input.getPrimaryVideoTrack();
        const at = await input.getPrimaryAudioTrack();
        const dur = clip.e - clip.s;
        const vref = videos.get(clip.key) || { uri: clip.uri };
        // decoder: hardware first, then software; probe by pulling the first frame
        let sink = null, iter = null, first = null, firstErr = null;
        for (const hw of ['no-preference', 'prefer-software']) {
          try {
            sink = new VideoSampleSink(vt, { hardwareAcceleration: hw });
            iter = sink.samples(clip.s, clip.e);
            const r0 = await iter.next();
            if (r0.done) throw new Error('kare yok');
            first = r0.value; break;
          } catch (e) {
            firstErr = firstErr || e;
            try { iter && (await iter.return()); } catch {}
            sink = null; iter = null;
            await new Promise((r) => setTimeout(r, 150));
          }
        }
        if (!iter) { onLog && onLog(`⚠ ${clip.name} atlandı (video çözülemedi: ${firstErr && firstErr.message})`); continue; }
        onClip && onClip(clip);
        // audio: whole-file Web Audio decode (robust), fallback to WebCodecs, fallback silence
        let full = null;
        try { full = await decodeFileAudio(vref, SR, 2); } catch (e) { full = null; }
        if (asrc) {
          let ab;
          try { ab = await clipAudio(full ? null : at, clip, tOut, total, music, full); }
          catch (e) { ab = await clipAudio(null, clip, tOut, total, music, null); }
          await asrc.add(ab);
        }
        full = null;
        const natural = style.look !== 'energetic';
        drawFrame.natural = natural;
        const groups = style.captions && a ? (natural ? chunkSentences : chunkWords)(captionWords(clip, a)) : [];
        const shadeOv = natural ? ov('shade', (x) => shade(x, H * 0.55)) : null;
        const sigOv = natural && style.signature ? ov('sig', (x) => drawSignature(x, style.signature, short.tag)) : null;
        let lastT = -1;
        try {
          for (let r = { value: first, done: false }; !r.done; r = await iter.next()) {
            const smp = r.value;
            try {
              if (signal && signal.aborted) throw new Error('İptal edildi');
              const timestamp = smp.timestamp, duration = smp.duration;
              if (timestamp + duration <= clip.s) continue;
              const lt = Math.max(0, timestamp - clip.s);
              if (lt <= lastT || (lastT >= 0 && lt - lastT < 1 / 31)) continue; // cap at 30 fps
              const fd = Math.min(Math.max(duration || 1 / 30, 1 / 30), dur - lt);
              if (fd <= 0) break;
              drawFrame(ctx, smp, lt, dur, ci, k);
              const gi = groups.findIndex((x) => lt >= x.s - 0.05 && lt < x.e + (natural ? 0.35 : 0.25));
              const g = gi >= 0 ? groups[gi] : null;
              const tAlpha = ci === 0 && style.titleCard ? Math.min(1, lt / 0.5) * Math.min(1, ((natural ? 3.2 : 2.6) - lt) / 0.5) : 0;
              if (natural) {
                if (g || tAlpha > 0) blit(ctx, shadeOv, 1);
                if (g) blit(ctx, ov('c' + ci + '_' + gi, (x) => paintCaptionNatural(x, g)), Math.min(1, (lt - g.s + 0.05) / 0.15) * Math.min(1, (g.e + 0.35 - lt) / 0.15));
                if (tAlpha > 0) blit(ctx, ov('title', (x) => paintEditorialTitle(x, short.title)), tAlpha);
                if (sigOv) blit(ctx, sigOv, 1);
              } else {
                if (g) { const wi = g.words.findIndex((w) => lt >= w.s && lt < w.e + 0.05); blit(ctx, ov('c' + ci + '_' + gi + '_' + wi, (x) => drawCaption(x, g, wi >= 0 ? g.words[wi].s + 0.001 : -1, style)), 1); }
                if (tAlpha > 0) blit(ctx, ov('title', (x) => drawTitle(x, short.title, 0)), tAlpha);
              }
              await vsrc.add(tOut + lt, fd);
              lastT = lt;
              if (!thumb && tOut + lt > 0.8) { thumb = await snap(canvas); }
              if (preview) preview(canvas);
              onProgress && onProgress((tOut + lt) / total);
            } finally { smp.close(); }
          }
        } catch (e) {
          if (signal && signal.aborted) throw e;
          onLog && onLog(`⚠ ${clip.name}: video yarıda kesildi (${e.message}), son kare tutuldu`);
        } finally {
          try { await iter.return(); } catch {}
        }
        // keep audio/video in sync: hold the last frame if the decoder stopped early
        for (let t = Math.max(0, lastT + 1 / 30); t < dur - 0.001; t += 1 / 30) {
          await vsrc.add(tOut + t, Math.min(1 / 30, dur - t));
        }
        tOut += dur;
      } finally { input.dispose?.(); }
    }
    vsrc.close(); asrc && asrc.close();
    await output.finalize();
    ok = true;
  } catch (e) {
    try { await output.cancel(); } catch {}
    writer.finish(false);
    throw e;
  }
  const uri = writer.finish(ok);
  return { uri, thumb, codec: vcodec + '/' + acodec, dur: tOut };
}

async function snap(canvas) {
  const c = new OffscreenCanvas(216, 384); c.getContext('2d').drawImage(canvas, 0, 0, 216, 384);
  const b = await c.convertToBlob({ type: 'image/jpeg', quality: 0.7 });
  return new Promise((r) => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(b); });
}
