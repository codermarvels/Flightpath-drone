const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('fpDesktop', {
  onCardLogs: (cb) => ipcRenderer.on('card-logs', (_e, info) => cb(info)),
  readLog: (p) => ipcRenderer.invoke('read-log', p),
  openLogDialog: () => ipcRenderer.invoke('open-log-dialog'),
  saveFile: (name, data) => ipcRenderer.invoke('save-file', name, data),
});
