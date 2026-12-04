// Ponte segura entre a interface e o processo principal.
const { contextBridge, ipcRenderer } = require('electron');

const on = (channel, cb) => {
  const fn = (_e, ...args) => cb(...args);
  ipcRenderer.on(channel, fn);
  return () => ipcRenderer.removeListener(channel, fn);
};

contextBridge.exposeInMainWorld('ahg', {
  isElectron: true,
  storeGet: () => ipcRenderer.invoke('store:get'),
  storeSet: (patch) => ipcRenderer.invoke('store:set', patch),
  screenSources: () => ipcRenderer.invoke('screen:sources'),
  screenSelect: (sel) => ipcRenderer.invoke('screen:select', sel),
  audioCapAvailable: () => ipcRenderer.invoke('audiocap:available'),
  audioCapStart: (opts) => ipcRenderer.invoke('audiocap:start', opts),
  audioCapStop: () => ipcRenderer.invoke('audiocap:stop'),
  onAudioCapData: (cb) => on('audiocap:data', (buf) => cb(buf)),
  onAudioCapEnd: (cb) => on('audiocap:end', cb),
  pttSet: (binding) => ipcRenderer.invoke('ptt:set', binding),
  pttCapture: () => ipcRenderer.invoke('ptt:capture'),
  onPtt: (cb) => on('ptt', cb),
  onUpdateInstalling: (cb) => on('update:installing', cb),
  version: () => ipcRenderer.invoke('app:version'),
  autostart: (on) => ipcRenderer.invoke('app:autostart', on),
  show: () => ipcRenderer.send('app:show'),
});
