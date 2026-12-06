import { contextBridge, ipcRenderer } from 'electron'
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
