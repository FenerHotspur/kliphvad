// Procedural background music: every Short gets a different seed/style,
// so no two videos share the same track. Notes are scheduled per clip
// window [t0, t0+len) of song time into an OfflineAudioContext.

export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const STYLES = ['lofi', 'house', 'ambient', 'pluck', 'hiphop'];
const STYLE_NAMES = { lofi: 'Lo-fi', house: 'Chill house', ambient: 'Ambient', pluck: 'Pop pluck', hiphop: 'Boom bap' };

const PROGS = [
  [0, 5, 3, 4], [0, 3, 4, 4], [5, 3, 0, 4], [0, 4, 5, 3], [1, 4, 0, 0], [0, 5, 1, 4], [3, 4, 2, 5],
];
const MAJOR = [0, 2, 4, 5, 7, 9, 11];
const MINOR = [0, 2, 3, 5, 7, 8, 10];

export function makeSong(seed, avoidStyle, soft) {
  const r = rng(seed);
  const pool = soft ? ['lofi', 'ambient', 'pluck'] : STYLES;
  let style = pool[Math.floor(r() * pool.length)];
  if (style === avoidStyle) style = pool[(pool.indexOf(style) + 1 + Math.floor(r() * (pool.length - 1))) % pool.length];
  const bpm = {
    lofi: 72 + r() * 16, house: 116 + r() * 8, ambient: 64 + r() * 12, pluck: 96 + r() * 16, hiphop: 86 + r() * 8,
  }[style];
  const minor = r() < 0.55;
  const root = 45 + Math.floor(r() * 10); // A2..F#3
  const prog = PROGS[Math.floor(r() * PROGS.length)];
  const swing = style === 'lofi' || style === 'hiphop' ? 0.08 + r() * 0.08 : 0;
  const bright = 900 + r() * 1800;
  return { seed, style, name: STYLE_NAMES[style] + ' #' + (seed % 1000), bpm, minor, root, prog, swing, bright, arpPat: Math.floor(r() * 4) };
}

const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);

function chordNotes(song, bar) {
  const scale = song.minor ? MINOR : MAJOR;
  const deg = song.prog[bar % song.prog.length];
  const pick = (d) => song.root + 12 + scale[d % 7] + 12 * Math.floor(d / 7);
  return [pick(deg), pick(deg + 2), pick(deg + 4), pick(deg + 6)];
}
function bassNote(song, bar) {
  const scale = song.minor ? MINOR : MAJOR;
  return song.root - 12 + scale[song.prog[bar % song.prog.length] % 7];
}

let noiseCache = new WeakMap();
function noise(ctx) {
  let b = noiseCache.get(ctx);
  if (!b) {
    b = ctx.createBuffer(1, ctx.sampleRate * 1, ctx.sampleRate);
    const d = b.getChannelData(0);
    let s = 12345;
    for (let i = 0; i < d.length; i++) { s = (s * 1103515245 + 12345) & 0x7fffffff; d[i] = s / 0x3fffffff - 1; }
    noiseCache.set(ctx, b);
  }
  return b;
}

// --- instruments: (ctx, out, when, ...) ; `when` is ctx time ---
function kick(ctx, out, w, v = 1) {
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.frequency.setValueAtTime(140, w); o.frequency.exponentialRampToValueAtTime(42, w + 0.12);
  g.gain.setValueAtTime(0.0001, w); g.gain.exponentialRampToValueAtTime(0.9 * v, w + 0.005); g.gain.exponentialRampToValueAtTime(0.001, w + 0.32);
  o.connect(g).connect(out); o.start(w); o.stop(w + 0.35);
}
function snare(ctx, out, w, v = 1, clap = false) {
  const n = ctx.createBufferSource(); n.buffer = noise(ctx);
  const f = ctx.createBiquadFilter(); f.type = clap ? 'bandpass' : 'highpass'; f.frequency.value = clap ? 1500 : 1200;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, w); g.gain.exponentialRampToValueAtTime(0.45 * v, w + 0.004); g.gain.exponentialRampToValueAtTime(0.001, w + (clap ? 0.16 : 0.22));
  n.connect(f).connect(g).connect(out); n.start(w, Math.random() * 0.5); n.stop(w + 0.25);
}
function hat(ctx, out, w, v = 1, open = false) {
  const n = ctx.createBufferSource(); n.buffer = noise(ctx);
  const f = ctx.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 7000;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, w); g.gain.exponentialRampToValueAtTime(0.18 * v, w + 0.002); g.gain.exponentialRampToValueAtTime(0.001, w + (open ? 0.2 : 0.05));
  n.connect(f).connect(g).connect(out); n.start(w, Math.random() * 0.5); n.stop(w + 0.22);
}
function bass(ctx, out, w, note, dur, v = 1) {
  const o = ctx.createOscillator(), g = ctx.createGain(), f = ctx.createBiquadFilter();
  o.type = 'triangle'; o.frequency.value = mtof(note);
  f.type = 'lowpass'; f.frequency.value = 400;
  g.gain.setValueAtTime(0.0001, w); g.gain.exponentialRampToValueAtTime(0.5 * v, w + 0.02);
  g.gain.setTargetAtTime(0.0001, w + dur * 0.85, 0.05);
  o.connect(f).connect(g).connect(out); o.start(w); o.stop(w + dur + 0.3);
}
function keys(ctx, out, w, notes, dur, song, v = 1, type = 'keys') {
  for (const n of notes) {
    const g = ctx.createGain(), f = ctx.createBiquadFilter();
    f.type = 'lowpass'; f.frequency.value = song.bright * (type === 'pad' ? 0.7 : 1);
    const atk = type === 'pad' ? Math.min(0.8, dur * 0.4) : 0.01;
    const lvl = (type === 'pad' ? 0.06 : 0.07) * v;
    g.gain.setValueAtTime(0.0001, w); g.gain.linearRampToValueAtTime(lvl, w + atk);
    g.gain.setTargetAtTime(0.0001, w + dur * (type === 'pluck' ? 0.1 : 0.9), type === 'pluck' ? 0.08 : 0.25);
    const oscs = type === 'pad' ? ['sawtooth', 'sawtooth'] : type === 'pluck' ? ['triangle'] : ['sine', 'triangle'];
    oscs.forEach((t, i) => {
      const o = ctx.createOscillator(); o.type = t; o.frequency.value = mtof(n);
      o.detune.value = type === 'pad' ? (i ? 9 : -9) : 0;
      o.connect(f); o.start(w); o.stop(w + dur + 1.2);
    });
    f.connect(g).connect(out);
  }
}

// Schedules song events between song-time t0 and t0+len into ctx at offset (ctx time = songTime - t0).
export function scheduleSong(ctx, out, song, t0, len) {
  const beat = 60 / song.bpm, bar = beat * 4, step = beat / 4;
  const firstStep = Math.max(0, Math.floor((t0 - 2) / step));
  const lastStep = Math.ceil((t0 + len) / step);
  for (let i = firstStep; i <= lastStep; i++) {
    let st = i * step;
    const s16 = i % 16, b = Math.floor(i / 16);
    if (song.swing && s16 % 2 === 1) st += song.swing * step * 2;
    const w = st - t0;
    if (w < -1.5 || w > len) continue;
    const wc = Math.max(0, w);
    const onlyTail = w < 0; // started before window: only sustained parts
    const S = song.style;
    const intro = b < 1; // first bar softer
    if (onlyTail && s16 === 0 && S !== 'house') {
      const rem = bar * 0.95 + w;
      if (rem > 0.3) {
        keys(ctx, out, 0, chordNotes(song, b), rem, song, 1, S === 'ambient' ? 'pad' : 'keys');
        bass(ctx, out, 0, bassNote(song, b), Math.min(rem, bar * 0.45), 0.7);
      }
    }
    if (!onlyTail) {
      if (S === 'house') {
        if (s16 % 4 === 0) kick(ctx, out, wc, intro ? 0.5 : 0.9);
        if (s16 % 4 === 2) hat(ctx, out, wc, 1, true);
        if (s16 === 4 || s16 === 12) snare(ctx, out, wc, 0.6, true);
        if (s16 % 2 === 1) hat(ctx, out, wc, 0.5);
        if ([0, 3, 6, 10].includes(s16)) bass(ctx, out, wc, bassNote(song, b) + 12, step * 2, 0.8);
        if ([2, 7, 10].includes(s16)) keys(ctx, out, wc, chordNotes(song, b).slice(0, 3), step * 1.5, song, 0.9, 'pluck');
      } else if (S === 'lofi' || S === 'hiphop') {
        if (s16 === 0 || s16 === 10 || (S === 'hiphop' && s16 === 7)) kick(ctx, out, wc, 0.8);
        if (s16 === 4 || s16 === 12) snare(ctx, out, wc, 0.55);
        if (s16 % 2 === 0) hat(ctx, out, wc, s16 % 4 === 0 ? 0.6 : 0.35);
        if (s16 === 0) bass(ctx, out, wc, bassNote(song, b), bar * 0.45, 0.9);
        if (s16 === 8) bass(ctx, out, wc, bassNote(song, b) + (S === 'hiphop' ? 7 : 0), bar * 0.4, 0.8);
        if (s16 === 0) keys(ctx, out, wc, chordNotes(song, b), bar * 0.95, song, 1, 'keys');
      } else if (S === 'ambient') {
        if (s16 === 0) keys(ctx, out, wc, chordNotes(song, b), bar * 1.1, song, 1, 'pad');
        if (s16 === 0) bass(ctx, out, wc, bassNote(song, b), bar, 0.5);
        if (s16 % 4 === 2) {
          const c = chordNotes(song, b); keys(ctx, out, wc, [c[(s16 / 4 + song.arpPat) % 4 | 0] + 12], beat * 2, song, 0.6, 'pluck');
        }
      } else { // pluck pop
        if (s16 === 0 || s16 === 8) kick(ctx, out, wc, 0.8);
        if (s16 === 4 || s16 === 12) snare(ctx, out, wc, 0.5, true);
        if (s16 % 4 === 2) hat(ctx, out, wc, 0.4);
        if (s16 % 2 === 0) {
          const c = chordNotes(song, b); const pat = [0, 1, 2, 3, 2, 1, 0, 2];
          keys(ctx, out, wc, [c[pat[((s16 / 2) + song.arpPat) % 8]] + 12], step * 2, song, 0.8, 'pluck');
        }
        if (s16 === 0) bass(ctx, out, wc, bassNote(song, b), bar * 0.9, 0.8);
      }
    }
  }
}
