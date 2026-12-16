// Imports the user's own Stories from an Instagram data export (zip).
// Streams the zip (can be several GB) and copies every story video into the "Kaynak" folder.
import { Unzip, UnzipInflate } from 'fflate';
import { mediaUrl } from './engine.js';

const IS_STORY = /(^|\/)stories\/.*\.(mp4|mov|m4v)$/i;

function chunkWriter(N, id) {
  let buf = [], size = 0, pos = 0, chain = Promise.resolve();
  const b64 = (u8) => new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result).slice(String(fr.result).indexOf(',') + 1));
    fr.onerror = rej; fr.readAsDataURL(new Blob([u8]));
  });
  const flush = () => {
    if (!size) return chain;
    const all = new Uint8Array(size); let o = 0;
    for (const b of buf) { all.set(b, o); o += b.length; }
    const at = pos; pos += size; buf = []; size = 0;
    chain = chain.then(async () => {
      const ok = N.writeBytes ? await N.writeBytes(id, at, all) : N.write(id, at, await b64(all));
      if (!ok) throw new Error('yazma hatası');
    });
    return chain;
  };
  return {
    push(u8) { buf.push(u8.slice()); size += u8.length; if (size >= 1 << 20) flush(); },
    async end() { flush(); await chain; return N.closeOutput(id, true); },
    get chain() { return chain; },
  };
}

export async function importInstagramZip(uri, onProgress, already) {
  const N = window.Native;
  const resp = await fetch(mediaUrl(uri));
  if (!resp.ok) throw new Error('zip okunamadı (' + resp.status + ')');
  const total = +resp.headers.get('content-length') || 0;
  const reader = resp.body.getReader();
  const unzip = new Unzip();
  unzip.register(UnzipInflate);
  let found = 0, saved = 0, skipped = 0, read = 0, pending = Promise.resolve(), current = '', active = null;
  const names = [];
  unzip.onfile = (file) => {
    if (!IS_STORY.test(file.name)) return;
    found++;
    const base = file.name.split('/').pop();
    const month = (file.name.match(/stories\/(\d{6})\//) || [])[1] || '';
    const name = 'story_' + (month ? month + '_' : '') + base;
    if (already.has(name)) { skipped++; return; }
    const id = N.openOutputIn(name, 'kaynak');
    if (id < 0) return;
    const w = chunkWriter(N, id);
    current = name; active = w;
    file.ondata = (err, chunk, final) => {
      if (err) { pending = pending.then(() => N.closeOutput(id, false)); return; }
      if (chunk && chunk.length) w.push(chunk);
      if (final) { pending = pending.then(() => w.end()).then(() => { saved++; names.push(name); }); }
    };
    file.start();
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (value) { read += value.length; unzip.push(value, false); }
    if (done) { unzip.push(new Uint8Array(0), true); break; }
    await pending; // backpressure: don't run ahead of the disk writes
    if (active) await active.chain;
    onProgress && onProgress({ p: total ? read / total : 0, found, saved, current });
  }
  await pending;
  onProgress && onProgress({ p: 1, found, saved, current: '' });
  return { found, saved, skipped, names };
}
