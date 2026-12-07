// App self-update (electron-updater): pure helpers plus a factory that wires
// an injected autoUpdater instance. This module never imports
// electron-updater itself, so it loads under plain node (tests) and in dev
// builds; only the main process passes the real autoUpdater in.
//
// The Desktop ships as a portable .exe published as a GitHub prerelease
// (desktop-main-<sha>), so the updater follows prereleases
// (allowPrerelease) and never downloads on its own (autoDownload off): the
// user clicks Download, then "Update and restart". electron-updater reads
// the update manifest (dist/latest.yml) that the Build Windows workflow
// publishes next to the .exe.

export const APP_UPDATE_CHECK_DELAY_MS = 30_000

export const APP_UPDATE_STATUSES = [
  'idle',
  'checking',
  'up-to-date',
  'available',
  'downloading',
  'downloaded',
  'error',
  'unavailable',
]

// Parse "1.0.0-ci.12" into { major, minor, patch, prerelease: ['ci', 12] }.
// Returns null when the version does not parse.
export function parseVersion(version) {
  if (typeof version !== 'string') return null
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(version.trim())
  if (!match) return null
  const prerelease = match[4]
    ? match[4].split('.').map((part) => (/^\d+$/.test(part) ? Number(part) : part))
    : []
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease,
  }
}

// Compare two versions: -1 when a < b, 0 when equal, 1 when a > b.
// A version that does not parse sorts below one that does. Numeric
// prerelease identifiers compare numerically, so 1.0.0-ci.2 < 1.0.0-ci.10,
// and a release beats its own prereleases (1.0.0 > 1.0.0-ci.99).
export function compareVersions(a, b) {
  const parsedA = parseVersion(a)
  const parsedB = parseVersion(b)
  if (!parsedA && !parsedB) return 0
  if (!parsedA) return -1
  if (!parsedB) return 1
  for (const key of ['major', 'minor', 'patch']) {
    if (parsedA[key] !== parsedB[key]) return parsedA[key] < parsedB[key] ? -1 : 1
  }
  if (parsedA.prerelease.length === 0 && parsedB.prerelease.length === 0) return 0
  if (parsedA.prerelease.length === 0) return 1
  if (parsedB.prerelease.length === 0) return -1
  const length = Math.max(parsedA.prerelease.length, parsedB.prerelease.length)
  for (let i = 0; i < length; i++) {
    const partA = parsedA.prerelease[i]
    const partB = parsedB.prerelease[i]
    if (partA === undefined) return -1
    if (partB === undefined) return 1
    if (partA === partB) continue
    if (typeof partA === 'number' && typeof partB === 'number') return partA < partB ? -1 : 1
    return String(partA) < String(partB) ? -1 : 1
  }
  return 0
}

export function isUpdateNewer(currentVersion, latestVersion) {
  return compareVersions(latestVersion, currentVersion) > 0
}

// Clamp a download percent to 0..100 and render it as "42%".
export function formatDownloadProgress(percent) {
  const value = Number.isFinite(percent) ? Math.round(percent) : 0
  return `${Math.min(100, Math.max(0, value))}%`
}

const initialState = (currentVersion) => ({
  status: 'idle',
  currentVersion: currentVersion || '',
  latestVersion: null,
  percent: 0,
  error: null,
})

// Wire an autoUpdater instance (electron-updater) into a small state
// machine. `onState` is called with a fresh state object on every change.
// In dev builds (not packaged) the updater reports 'unavailable' and never
// touches autoUpdater.
export function createAppUpdater({ autoUpdater, isPackaged, currentVersion, onState, checkDelayMs = APP_UPDATE_CHECK_DELAY_MS }) {
  let state = initialState(currentVersion)
  let autoCheckTimer = null

  const emit = (patch) => {
    state = { ...state, ...patch }
    onState?.({ ...state })
  }

  if (!isPackaged || !autoUpdater) {
    state = {
      ...state,
      status: 'unavailable',
      error: isPackaged ? 'Self-update is not available.' : 'Self-update is only available in the installed app.',
    }
    return {
      getState: () => ({ ...state }),
      check: async () => ({ ...state }),
      download: async () => ({ ...state }),
      restart: () => ({ ...state }),
      startAutoCheck: () => () => {},
      dispose: () => {},
    }
  }

  autoUpdater.allowPrerelease = true
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = false
  autoUpdater.logger = console

  autoUpdater.on('checking-for-update', () => {
    emit({ status: 'checking', percent: 0, error: null })
  })
  autoUpdater.on('update-available', (info) => {
    emit({ status: 'available', latestVersion: info?.version || null, percent: 0, error: null })
  })
  autoUpdater.on('update-not-available', () => {
    emit({ status: 'up-to-date', latestVersion: null, percent: 0, error: null })
  })
  autoUpdater.on('download-progress', (progress) => {
    emit({ status: 'downloading', percent: Math.min(100, Math.max(0, Math.round(progress?.percent ?? 0))) })
  })
  autoUpdater.on('update-downloaded', (info) => {
    emit({ status: 'downloaded', latestVersion: info?.version || state.latestVersion, percent: 100, error: null })
  })
  autoUpdater.on('error', (error) => {
    emit({ status: 'error', error: error?.message || String(error || 'Update check failed.') })
  })

  const check = async () => {
    if (state.status === 'downloading' || state.status === 'downloaded') return { ...state }
    emit({ status: 'checking', percent: 0, error: null })
    try {
      await autoUpdater.checkForUpdates()
    } catch (error) {
      emit({ status: 'error', error: error?.message || String(error || 'Update check failed.') })
    }
    return { ...state }
  }

  const download = async () => {
    if (state.status !== 'available') return { ...state }
    emit({ status: 'downloading', percent: 0, error: null })
    try {
      await autoUpdater.downloadUpdate()
    } catch (error) {
      emit({ status: 'error', error: error?.message || String(error || 'Download failed.') })
    }
    return { ...state }
  }

  // Install the downloaded update: quit and relaunch on the new version.
  // Refused unless a download already completed.
  const restart = () => {
    if (state.status !== 'downloaded') return { ...state }
    autoUpdater.quitAndInstall(false, true)
    return { ...state }
  }

  const startAutoCheck = () => {
    if (autoCheckTimer) return () => clearTimeout(autoCheckTimer)
    autoCheckTimer = setTimeout(() => {
      autoCheckTimer = null
      void check()
    }, checkDelayMs)
    return () => {
      clearTimeout(autoCheckTimer)
      autoCheckTimer = null
    }
  }

  const dispose = () => {
    if (autoCheckTimer) {
      clearTimeout(autoCheckTimer)
      autoCheckTimer = null
    }
  }

  return { getState: () => ({ ...state }), check, download, restart, startAutoCheck, dispose }
}
