// Electron shell: wraps app/index.html as a desktop app and watches for a
// drone SD card / flight controller mounted as USB storage.
const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const fs = require('fs');
const path = require('path');
const os = require('os');

let win;

function createWindow() {
  win = new BrowserWindow({
    width: 1400, height: 900, minWidth: 900, minHeight: 600,
    title: 'Flight Path Analyser',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  win.loadFile(path.join(__dirname, '..', 'app', 'index.html'));
  win.webContents.on('did-finish-load', () => scanCards(true));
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

app.whenReady().then(() => {
  createWindow();
  setInterval(() => scanCards(false), 3000);
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
