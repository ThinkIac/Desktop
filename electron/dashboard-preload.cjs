// Preload do dashboard (CommonJS): com sandbox:true o Electron carrega o
// preload como script clássico — um .mjs com `import` falha com
// "Cannot use import statement outside a module" e o window.dashboard nunca
// existe. O window-preload.cjs já usa este padrão e funciona.
const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('dashboard', {
  listProfiles: () => ipcRenderer.invoke('dashboard:list-profiles'),
  createProfile: (data) => ipcRenderer.invoke('dashboard:create-profile', data),
  openCloud: () => ipcRenderer.invoke('dashboard:open-cloud'),
  openProfile: (id) => ipcRenderer.invoke('dashboard:open-profile', id),
  deleteProfile: (id) => ipcRenderer.invoke('dashboard:delete-profile', id),
  getPrimaryUser: (id) => ipcRenderer.invoke('dashboard:get-primary-user', id),
  resetPassword: (id, newPassword) => ipcRenderer.invoke('dashboard:reset-password', id, newPassword),
  onProfilesChanged: (callback) => ipcRenderer.on('dashboard:profiles-changed', (_event, data) => callback(data)),
  onShowCreate: (callback) => ipcRenderer.on('dashboard:show-create', () => callback()),
})
