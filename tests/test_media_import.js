// Tests photo/video import from a fake camera SD card. Run: node tests/test_media_import.js
const fs = require('fs'), path = require('path'), os = require('os');
const M = require('../electron/media-import.js');
const assert = (c, m) => { if (!c) { console.error('FAIL:', m); process.exitCode = 1; } else console.log('ok -', m); };

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fp-media-'));
  const card = path.join(tmp, 'card'), dest = path.join(tmp, 'out');
  const mk = (rel, bytes) => { const p = path.join(card, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, Buffer.alloc(bytes, 7)); };
  mk('DCIM/100MEDIA/DJI_0001.JPG', 5000);
  mk('DCIM/100MEDIA/DJI_0002.jpg', 6000);
  mk('DCIM/100MEDIA/DJI_0003.MP4', 30 * 1024 * 1024);
  mk('DCIM/101MEDIA/DJI_0001.JPG', 7000);         // same name, different folder: must not collide
  mk('DCIM/100MEDIA/._DJI_0001.JPG', 100);        // macOS junk: ignored
  mk('MISC/notes.txt', 50);                       // not media: ignored
  mk('.Trashes/old.jpg', 50);                     // trash: ignored
  mk('APM/LOGS/00000001.BIN', 1000);              // flight log: ignored
  const files = await M.scanVolume(card);
  const s = M.summarise(files);
  assert(s.photos === 3 && s.videos === 1, `scan found 3 photos + 1 video (got ${s.photos}+${s.videos})`);
  let prog = [];
  const r1 = await M.importFiles(files, dest, (p) => prog.push(p));
  assert(r1.copied === 4 && r1.skipped === 0 && !r1.failed.length, 'first import copied 4 files');
  assert(fs.readFileSync(path.join(dest, 'DCIM/101MEDIA/DJI_0001.JPG')).length === 7000, 'folder structure kept (no name collisions)');
  assert(fs.statSync(path.join(dest, 'DCIM/100MEDIA/DJI_0003.MP4')).size === 30 * 1024 * 1024, '30 MB video copied whole');
  assert(prog.length > 4 && prog[prog.length - 1].bytes === prog[prog.length - 1].total, 'progress reported to 100%');
  assert(!fs.readdirSync(path.join(dest, 'DCIM/100MEDIA')).some((f) => f.endsWith('.part')), 'no partial files left');
  const r2 = await M.importFiles(files, dest);
  assert(r2.copied === 0 && r2.skipped === 4, 'second import skips everything already copied');
  mk('DCIM/100MEDIA/DJI_0004.JPG', 4000);
  const r3 = await M.importFiles(await M.scanVolume(card), dest);
  assert(r3.copied === 1 && r3.skipped === 4, 'only the new photo is copied next time');
  const src = path.join(card, 'DCIM/100MEDIA/DJI_0001.JPG');
  assert(fs.existsSync(src), 'nothing deleted from the card');
  fs.rmSync(tmp, { recursive: true, force: true });
})();
