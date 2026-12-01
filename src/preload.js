'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  onState: cb => ipcRenderer.on('state', (e, d) => cb(d)),
  dragStart: () => ipcRenderer.send('drag-start'),
  dragMove: d => ipcRenderer.send('drag-move', d),
  dragEnd: () => ipcRenderer.send('drag-end'),
  refresh: () => ipcRenderer.send('refresh'),
  openPanel: () => ipcRenderer.send('open-panel'),
  menu: () => ipcRenderer.send('menu'),
});
