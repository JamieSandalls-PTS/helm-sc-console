const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('helm', {
  state: () => ipcRenderer.invoke('state'),
  frame: () => ipcRenderer.invoke('frame'),
  connect: (opts) => ipcRenderer.invoke('connect', opts),
  disconnect: () => ipcRenderer.invoke('disconnect'),
  trigger: (name, holdMs) => ipcRenderer.invoke('trigger', name, holdMs),
  talk: () => ipcRenderer.invoke('talk'),
  sendAudio: (samples) => ipcRenderer.invoke('voice:audio', samples),
  refreshActions: () => ipcRenderer.invoke('actions:refresh'),
  setConfig: (patch) => ipcRenderer.invoke('config:set', patch),
  setPhrases: (action, phrases) => ipcRenderer.invoke('phrases:set', action, phrases),
  on: (channel, cb) => {
    if (!['state', 'frame', 'voice', 'log'].includes(channel)) return;
    ipcRenderer.on(channel, (_e, payload) => cb(payload));
  },
});
