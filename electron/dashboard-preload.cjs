// Dashboard preload (CommonJS): with sandbox:true Electron loads the
// preload as a classic script — a .mjs with `import` fails with
// "Cannot use import statement outside a module" and window.dashboard
// never exists. window-preload.cjs already uses this pattern and works.
const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('dashboard', {
  listProfiles: () => ipcRenderer.invoke('dashboard:list-profiles'),
  createProfile: (data) => ipcRenderer.invoke('dashboard:create-profile', data),
  createCloudEnvironment: (data) => ipcRenderer.invoke('dashboard:create-cloud-environment', data),
  openCloudEnvironment: (id) => ipcRenderer.invoke('dashboard:open-cloud-environment', id),
  openCloud: () => ipcRenderer.invoke('dashboard:open-cloud'),
  openProfile: (id) => ipcRenderer.invoke('dashboard:open-profile', id),
  stopProfile: (id) => ipcRenderer.invoke('dashboard:stop-profile', id),
  restartProfile: (id) => ipcRenderer.invoke('dashboard:restart-profile', id),
  deleteProfile: (id) => ipcRenderer.invoke('dashboard:delete-profile', id),
  cloneProfile: (id) => ipcRenderer.invoke('dashboard:clone-profile', id),
  exportProfile: (id) => ipcRenderer.invoke('dashboard:export-profile', id),
  importProfile: () => ipcRenderer.invoke('dashboard:import-profile'),
  openLog: (id) => ipcRenderer.invoke('dashboard:open-log', id),
  openProfileFolder: (id) => ipcRenderer.invoke('dashboard:open-profile-folder', id),
  openInBrowser: (id) => ipcRenderer.invoke('dashboard:open-in-browser', id),
  getPrimaryUser: (id) => ipcRenderer.invoke('dashboard:get-primary-user', id),
  resetPassword: (id, newPassword) => ipcRenderer.invoke('dashboard:reset-password', id, newPassword),
  listPackages: (id) => ipcRenderer.invoke('dashboard:list-packages', id),
  enablePackage: (id, name, version) => ipcRenderer.invoke('dashboard:package-enable', id, name, version),
  disablePackage: (id, name) => ipcRenderer.invoke('dashboard:package-disable', id, name),
  removePackage: (id, name) => ipcRenderer.invoke('dashboard:package-remove', id, name),
  installPackageZip: (id) => ipcRenderer.invoke('dashboard:package-install-zip', id),
  installPackageGitHub: (id, repo) => ipcRenderer.invoke('dashboard:package-install-github', id, repo),
  installPackageChoice: (id, jobId, choice) => ipcRenderer.invoke('dashboard:package-install-choice', id, jobId, choice),
  listBlueprints: () => ipcRenderer.invoke('dashboard:list-blueprints'),
  saveBlueprint: (id, name) => ipcRenderer.invoke('dashboard:save-blueprint', id, name),
  deleteBlueprint: (id) => ipcRenderer.invoke('dashboard:delete-blueprint', id),
  checkRuntimeUpdate: (id) => ipcRenderer.invoke('dashboard:check-runtime-update', id),
  updateRuntime: (id) => ipcRenderer.invoke('dashboard:update-runtime', id),
  onProfilesChanged: (callback) => ipcRenderer.on('dashboard:profiles-changed', (_event, data) => callback(data)),
  onShowCreate: (callback) => ipcRenderer.on('dashboard:show-create', () => callback()),
})
