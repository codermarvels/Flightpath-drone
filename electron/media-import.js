// Finds photos/videos on SD cards / cameras mounted as drives and copies them
// to the laptop, keeping the card's folder structure. Files already copied
// (same path and size) are skipped, so importing the same card twice is safe.
'use strict';
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const PHOTO = new Set(['.jpg', '.jpeg', '.png', '.heic', '.dng', '.tif', '.tiff', '.raw', '.arw', '.cr2', '.cr3', '.nef', '.orf', '.rw2', '.raf', '.gpr', '.insp']);
const VIDEO = new Set(['.mp4', '.mov', '.avi', '.mkv', '.m4v', '.mts', '.m2ts', '.3gp', '.insv', '.lrv', '.360']);
const SKIP_DIRS = new Set(['.Spotlight-V100', '.Trashes', '.fseventsd', '.TemporaryItems', 'System Volume Information', '$RECYCLE.BIN', 'node_modules']);
const MAX_DEPTH = 6;

function kindOf(name) {
  const ext = path.extname(name).toLowerCase();
  return PHOTO.has(ext) ? 'photo' : VIDEO.has(ext) ? 'video' : null;
}

// Recursively lists media files on a volume.
async function scanVolume(root) {
  const files = [];
  async function walk(dir, depth) {
    if (depth > MAX_DEPTH) return;
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (e.name.startsWith('._')) continue; // macOS resource-fork files
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) await walk(p, depth + 1);
      } else if (e.isFile()) {
        const kind = kindOf(e.name);
        if (!kind) continue;
        try {
          const st = await fsp.stat(p);
          files.push({ path: p, rel: path.relative(root, p), kind, size: st.size, mtime: st.mtimeMs });
        } catch { /* unreadable: skip */ }
      }
    }
  }
  await walk(root, 0);
  files.sort((a, b) => a.mtime - b.mtime);
  return files;
}

function summarise(files) {
  const s = { photos: 0, videos: 0, bytes: 0, count: files.length, first: null, last: null };
  for (const f of files) {
    if (f.kind === 'photo') s.photos++; else s.videos++;
    s.bytes += f.size;
  }
  if (files.length) { s.first = files[0].mtime; s.last = files[files.length - 1].mtime; }
  return s;
}

// Copies files into destDir, reporting progress. Returns {copied, skipped, failed, bytes}.
async function importFiles(files, destDir, onProgress, isCancelled) {
  const total = files.reduce((a, f) => a + f.size, 0);
  let done = 0, copied = 0, skipped = 0;
  const failed = [];
  for (let i = 0; i < files.length; i++) {
    if (isCancelled && isCancelled()) break;
    const f = files[i];
    const dest = path.join(destDir, f.rel);
    let skip = false;
    try { const st = await fsp.stat(dest); skip = st.size === f.size; } catch { /* not there yet */ }
    if (skip) { skipped++; done += f.size; }
    else {
      try {
        await fsp.mkdir(path.dirname(dest), { recursive: true });
        const tmp = dest + '.part';
        await copyWithProgress(f.path, tmp, (n) => onProgress && onProgress({ index: i, count: files.length, file: f.rel, bytes: done + n, total }));
        await fsp.rename(tmp, dest);
        const t = new Date(f.mtime);
        await fsp.utimes(dest, t, t).catch(() => {});
        copied++;
      } catch (e) {
        failed.push({ file: f.rel, error: e.message });
      }
      done += f.size;
    }
    onProgress && onProgress({ index: i + 1, count: files.length, file: f.rel, bytes: done, total });
  }
  return { copied, skipped, failed, bytes: done, cancelled: !!(isCancelled && isCancelled()) };
}

function copyWithProgress(src, dst, onBytes) {
  return new Promise((resolve, reject) => {
    let n = 0, last = 0;
    const rs = fs.createReadStream(src, { highWaterMark: 1 << 20 });
    const ws = fs.createWriteStream(dst);
    rs.on('data', (c) => { n += c.length; if (n - last > (8 << 20)) { last = n; onBytes(n); } });
    rs.on('error', (e) => { ws.destroy(); fs.unlink(dst, () => reject(e)); });
    ws.on('error', (e) => { rs.destroy(); fs.unlink(dst, () => reject(e)); });
    ws.on('finish', resolve);
    rs.pipe(ws);
  });
}

module.exports = { scanVolume, summarise, importFiles, kindOf };
