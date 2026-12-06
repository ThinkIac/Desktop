// Preload da splash (CommonJS): com sandbox:true o Electron carrega o
// preload como script clássico — um .mjs com `import` falha com
// "Cannot use import statement outside a module" e o window.runtime nunca
// existe. O window-preload.cjs já usa este padrão e funciona.
const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('runtime', {
  onStatus: (callback) => ipcRenderer.on('runtime-status', (_event, message) => callback(message)),
  onShowCancel: (callback) => ipcRenderer.on('runtime-show-cancel', () => callback()),
  onFailure: (callback) => ipcRenderer.on('runtime-failure', (_event, message) => callback(message)),
  cancel: () => ipcRenderer.invoke('runtime-cancel'),
  retry: () => ipcRenderer.invoke('runtime-retry')
})
