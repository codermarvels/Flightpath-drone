// Electron shell: wraps app/index.html as a desktop app and watches for a
// drone SD card (USB storage), and downloads logs from a flight controller
// plugged in by USB (MAVLink over serial).
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const media = require('./media-import');
const fs = require('fs');
const path = require('path');
const os = require('os');

// USB (serial MAVLink) log download. Loaded defensively so the rest of the app
// still works if the native serialport module is unavailable.
let usb = null;
try { usb = require('./mavlink-logs'); } catch (e) { console.warn('USB download unavailable:', e.message); }

let win;

function createWindow() {
  win = new BrowserWindow({
    width: 1400, height: 900, minWidth: 900, minHeight: 600,
    title: 'Flight Path Analyser',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  win.loadFile(path.join(__dirname, '..', 'app', 'index.html'));
  win.webContents.on('did-finish-load', () => { scanCards(true); scanUsb(true); });
}

// ---- SD card / USB storage detection -------------------------------------
// ArduPilot writes DataFlash logs to APM/LOGS/*.BIN on the SD card.
function mountRoots() {
  // Override for testing, e.g. FP_MOUNT_ROOTS=/tmp/fake-volumes
  if (process.env.FP_MOUNT_ROOTS) return process.env.FP_MOUNT_ROOTS.split(path.delimiter);
  if (process.platform === 'darwin') return ['/Volumes'];
  if (process.platform === 'linux') {
    const user = os.userInfo().username;
    return [`/media/${user}`, `/run/media/${user}`, '/media', '/mnt'];
  }
  if (process.platform === 'win32') {
    const drives = [];
    for (let c = 68; c <= 90; c++) drives.push(String.fromCharCode(c) + ':\\'); // D: .. Z:
    return drives;
  }
  return [];
}

function listVolumes() {
  const vols = [];
  for (const root of mountRoots()) {
    if (process.platform === 'win32') { if (fs.existsSync(root)) vols.push({ name: root, path: root }); continue; }
    let entries = [];
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      if (e.name === 'Macintosh HD' || e.name.startsWith('.')) continue;
      vols.push({ name: e.name, path: path.join(root, e.name) });
    }
  }
  return vols;
}

function findLogs(vol) {
  const dirs = ['APM/LOGS', 'LOGS', 'APM/logs', 'logs', ''];
  const logs = [];
  for (const d of dirs) {
    const dir = path.join(vol.path, d);
    let files = [];
    try { files = fs.readdirSync(dir); } catch { continue; }
    for (const f of files) {
      if (!/\.(bin|tlog)$/i.test(f)) continue;
      const p = path.join(dir, f);
      try {
        const st = fs.statSync(p);
        if (st.isFile() && st.size > 1024) logs.push({ name: f, path: p, size: st.size, mtime: st.mtimeMs });
      } catch { /* ignore */ }
    }
    if (logs.length) break;
  }
  return logs.sort((a, b) => b.mtime - a.mtime);
}

let lastKey = '';
function scanCards(force) {
  if (!win) return;
  let found = null;
  for (const v of listVolumes()) {
    const logs = findLogs(v);
    if (logs.length) { found = { volume: v.name, logs }; break; }
  }
  const key = found ? found.volume + found.logs.length + found.logs[0].path : '';
  if (force || key !== lastKey) {
    lastKey = key;
    win.webContents.send('card-logs', found);
  }
}

// Only files the app found on a card, or that the user picked, may be read.
const allowed = new Set();

ipcMain.handle('read-log', (_e, p) => {
  const known = lastKey && listVolumes().some(v => findLogs(v).some(l => l.path === p));
  if (!known && !allowed.has(p)) throw new Error('File not permitted');
  const buf = fs.readFileSync(p);
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length);
});

ipcMain.handle('open-log-dialog', async () => {
  const res = await dialog.showOpenDialog(win, {
    title: 'Open flight log', properties: ['openFile'],
    filters: [{ name: 'ArduPilot logs', extensions: ['bin', 'BIN', 'tlog'] }, { name: 'All files', extensions: ['*'] }],
  });
  if (res.canceled || !res.filePaths[0]) return null;
  const p = res.filePaths[0];
  allowed.add(p);
  const buf = fs.readFileSync(p);
  return { name: path.basename(p), data: buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length) };
});

ipcMain.handle('save-file', async (_e, name, data) => {
  const res = await dialog.showSaveDialog(win, { defaultPath: name });
  if (res.canceled || !res.filePath) return false;
  fs.writeFileSync(res.filePath, Buffer.from(data));
  return true;
});

// ---- USB flight controller (MAVLink over serial) --------------------------
let link = null, linkInfo = null;
let lastUsbKey = '';

async function scanUsb(force) {
  if (!usb || !win || link) return;
  let ports = [];
  try { ports = (await usb.listCandidatePorts()).filter((p) => p.likely); } catch { /* ignore */ }
  const key = ports.map((p) => p.path).join(',');
  if (force || key !== lastUsbKey) { lastUsbKey = key; win.webContents.send('usb-ports', ports); }
}

async function disconnectUsb() {
  if (link) { const l = link; link = null; linkInfo = null; try { await l.close(); } catch { /* ignore */ } }
}

const AUTOPILOT_TYPES = { 1: 'Plane', 2: 'Multicopter (quad)', 3: 'Coaxial', 4: 'Helicopter', 10: 'Rover', 12: 'Sub',
  13: 'Multicopter (hexa)', 14: 'Multicopter (octo)', 15: 'Multicopter (tri)', 20: 'VTOL (quad)', 21: 'VTOL (tilt)' };

ipcMain.handle('usb-available', () => !!usb);

ipcMain.handle('usb-connect', async () => {
  if (!usb) throw new Error('USB support is not installed. Run "npm install" again.');
  await disconnectUsb();
  const ports = await usb.listCandidatePorts();
  const extra = process.env.FP_SERIAL_PORT ? [process.env.FP_SERIAL_PORT] : [];
  const { link: l, vehicle } = await usb.connectAny(ports, extra);
  link = l; linkInfo = { port: l.path, sysid: vehicle.sys, type: AUTOPILOT_TYPES[vehicle.type] || ('MAV type ' + vehicle.type) };
  l.on('close', () => { if (link === l) { link = null; linkInfo = null; win && win.webContents.send('usb-lost'); } });
  return linkInfo;
});

ipcMain.handle('usb-list', async () => {
  if (!link) throw new Error('Not connected to the drone.');
  return link.listLogs();
});

function logsFolder() {
  const dir = path.join(app.getPath('documents'), 'Flight Logs');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

ipcMain.handle('usb-download', async (_e, entry) => {
  if (!link) throw new Error('Not connected to the drone.');
  const data = await link.download(entry, (p) => win && win.webContents.send('usb-progress', p));
  // keep a copy so the flight doesn't need downloading again
  const d = entry.timeUtc ? new Date(entry.timeUtc * 1000) : new Date();
  const stamp = d.toISOString().slice(0, 16).replace('T', '_').replace(':', '-');
  const name = `${stamp}_log${entry.id}.bin`;
  let savedPath = null;
  try { savedPath = path.join(logsFolder(), name); fs.writeFileSync(savedPath, data); } catch (e) { savedPath = null; }
  return { name, savedPath, data: data.buffer.slice(data.byteOffset, data.byteOffset + data.length) };
});

ipcMain.handle('usb-cancel', () => { if (link && link.cancel) link.cancel(); });
ipcMain.handle('usb-disconnect', () => disconnectUsb());

// ---- Photos & videos import from SD cards / cameras -----------------------
const mediaCache = new Map(); // volume path -> scanned file list
let mediaCancel = false;

ipcMain.handle('media-scan', async () => {
  const out = [];
  for (const v of listVolumes()) {
    const files = await media.scanVolume(v.path);
    if (!files.length) continue;
    mediaCache.set(v.path, files);
    const sum = media.summarise(files);
    const day = new Date(sum.last || Date.now()).toISOString().slice(0, 10);
    out.push({ name: v.name, path: v.path, ...sum, defaultDest: path.join(app.getPath('documents'), 'Flight Media', day + '_' + v.name.replace(/[\\/:*?"<>|]/g, '_')) });
  }
  return out;
});

ipcMain.handle('media-choose-dest', async (_e, current) => {
  const res = await dialog.showOpenDialog(win, { title: 'Choose where to save photos & videos', defaultPath: current,
    properties: ['openDirectory', 'createDirectory'] });
  return res.canceled ? null : res.filePaths[0];
});

ipcMain.handle('media-import', async (_e, volPath, dest) => {
  const files = mediaCache.get(volPath) || await media.scanVolume(volPath);
  mediaCancel = false;
  let lastSent = 0;
  return media.importFiles(files, dest, (p) => {
    const now = Date.now();
    if (now - lastSent > 150 || p.index === p.count) { lastSent = now; win && win.webContents.send('media-progress', p); }
  }, () => mediaCancel);
});

ipcMain.handle('media-cancel', () => { mediaCancel = true; });
ipcMain.handle('media-reveal', (_e, dir) => shell.openPath(dir));

// Identify the app to map tile servers (some refuse requests from unknown clients).
// (Electron already adds the product name/version; drop the Electron token.)
app.userAgentFallback = app.userAgentFallback.replace(/ Electron\/\S+/, '');

app.whenReady().then(() => {
  createWindow();
  setInterval(() => scanCards(false), 3000);
  setInterval(() => scanUsb(false), 3000);
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { disconnectUsb(); if (process.platform !== 'darwin') app.quit(); });
