// Preload da faixa de título (CommonJS): com sandbox:true o Electron
// carrega o preload como script clássico — um .mjs com `import` falha com
// "Cannot use import statement outside a module" e o window.titlebar nunca
// existe. O window-preload.cjs já usa este padrão e funciona.
const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('titlebar', {
  onState: (callback) => ipcRenderer.on('titlebar:state', (_event, state) => callback(state)),
  getState: () => ipcRenderer.invoke('titlebar:get-state'),
  onShow: (callback) => ipcRenderer.on('titlebar:show', () => callback()),
  onHide: (callback) => ipcRenderer.on('titlebar:hide', () => callback()),
  hideDone: () => ipcRenderer.invoke('titlebar:hide-done'),
  minimize: () => ipcRenderer.invoke('titlebar:minimize'),
  maximize: () => ipcRenderer.invoke('titlebar:maximize'),
  close: () => ipcRenderer.invoke('titlebar:close'),
  togglePin: () => ipcRenderer.invoke('titlebar:toggle-pin'),
  openMenu: () => ipcRenderer.invoke('titlebar:open-menu'),
})
