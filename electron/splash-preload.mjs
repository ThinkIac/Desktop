import { contextBridge, ipcRenderer } from 'electron'
contextBridge.exposeInMainWorld('runtime', {
  onStatus: (callback) => ipcRenderer.on('runtime-status', (_event, message) => callback(message)),
  onShowCancel: (callback) => ipcRenderer.on('runtime-show-cancel', () => callback()),
  onFailure: (callback) => ipcRenderer.on('runtime-failure', (_event, message) => callback(message)),
  cancel: () => ipcRenderer.invoke('runtime-cancel'),
  retry: () => ipcRenderer.invoke('runtime-retry')
})
