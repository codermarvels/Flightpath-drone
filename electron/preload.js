const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('fpDesktop', {
  onCardLogs: (cb) => ipcRenderer.on('card-logs', (_e, info) => cb(info)),
  readLog: (p) => ipcRenderer.invoke('read-log', p),
  openLogDialog: () => ipcRenderer.invoke('open-log-dialog'),
  saveFile: (name, data) => ipcRenderer.invoke('save-file', name, data),
  usb: {
    available: () => ipcRenderer.invoke('usb-available'),
    connect: () => ipcRenderer.invoke('usb-connect'),
    list: () => ipcRenderer.invoke('usb-list'),
    download: (entry) => ipcRenderer.invoke('usb-download', entry),
    cancel: () => ipcRenderer.invoke('usb-cancel'),
    disconnect: () => ipcRenderer.invoke('usb-disconnect'),
    onPorts: (cb) => ipcRenderer.on('usb-ports', (_e, p) => cb(p)),
    onProgress: (cb) => ipcRenderer.on('usb-progress', (_e, p) => cb(p)),
    onLost: (cb) => ipcRenderer.on('usb-lost', () => cb()),
  },
});
