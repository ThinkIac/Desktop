import { app, BaseWindow, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, safeStorage, shell, WebContentsView } from 'electron'
import { createServer } from 'node:net'
// Note: electron-updater (electron/app-update.mjs) is kept for a future
// installer-based self-update; portable builds do not self-update.
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createCloudIntegration, isCloudUrl } from './cloud.mjs'
import { githubZipballUrl, installJobState, parseGitHubRepo } from './packages.mjs'
import { DEFAULT_CLOUD_URL, hasThinkiacMarker, validateCloudEnvironmentUrl } from './cloud-environments.mjs'
import { directorySize, ensureRuntime, installedRuntimeInfo, latestRuntimeRelease, openRuntimeLog, resolveReadyTimeout, startRuntime, waitForReady } from './runtime-manager.mjs'
import {
  buildExportMetadata,
  copyProfileContents,
  createCloudEnvironment,
  createCloneRecord,
  createProfile,
  createProfileFromExport,
  createQuickProfile,
  decryptAdminPassword,
  deleteBlueprint,
  ensureProfileManifest,
  listBlueprints,
  loadProfiles,
  markProfileUsed,
  packageCountFromLockText,
  profileDataDir,
  profileLockPath,
  profileLogPath,
  profilePortPath,
  profileRootDir,
  removeProfileDir,
  removeProfileRecord,
  saveBlueprint,
  updateStoredAdminPassword,
  validateExportMetadata,
  validatePassword,
} from './profiles.mjs'

// Title bar (~40px) with the controls outside the content. The shell uses
// height: 100dvh — a CSS margin on the body would create overflow at the
// bottom — so the "margin" is at window level: the bar is a
// WebContentsView and the content bounds start at y=40. In fullscreen or
// in a window narrower than 720px the bar hides and the floating hub
// inside the page appears (fallback).
const TITLEBAR_HEIGHT = 40
const NARROW_WIDTH = 720
// Cloud stays opt-in while Local Desktop is the default product. Set this
// explicitly for builds that include the Cloud surface.
const CLOUD_ENABLED = process.env.THINKIAC_DESKTOP_CLOUD === '1'

let cloud
let dashboardWin = null
let pendingDashboardCreate = false
// targetKey -> { win, content, titlebar, targetKey, titlebarVisible, titlebarHideResolve }
const windows = new Map()
// profileId -> { child, origin, logPath, port, profile }
const localRuntimes = new Map()
let appUpdater = null
// Start progress and failures, so the dashboard can show them: starting
// a local environment takes minutes on first boot, and until this was
// tracked the dashboard showed nothing at all while it booted — Start
// looked dead. profileId -> { step, total, message } / { message, logPath }
const startingState = new Map()
const startErrors = new Map()
let profilesStore = { version: 1, profiles: [], blueprints: [] }
let activeTarget = null // 'cloud' | 'cloud:<profileId>' | 'local:<profileId>' | null (dashboard)
let lastLocalTarget = null
let transition
let quitting = false
let pendingLink
let lastRuntimeStatus = null
let cancelLocalBoot = null

const userDataDir = () => app.getPath('userData')
const targetKeyForProfile = (profile) => `local:${profile.id}`
// Cloud environments open in their own in-app window (like the fixed
// Cloud), never in the system browser: each gets a 'cloud:<id>' target.
const cloudTargetKeyForProfile = (profile) => `cloud:${profile.id}`
const cloudEnvIdForTarget = (targetKey) => targetKey.startsWith('cloud:') ? targetKey.slice('cloud:'.length) : null
const isCloudTarget = (targetKey) => targetKey === 'cloud' || targetKey.startsWith('cloud:')
const profileIdForTarget = (targetKey) => targetKey.startsWith('local:') ? targetKey.slice('local:'.length) : null
const findProfile = (id) => profilesStore.profiles.find((profile) => profile.id === id)

if (process.platform === 'linux') app.commandLine.appendSwitch('ozone-platform', 'x11')

async function availablePort(preferred = 0) {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(preferred, '127.0.0.1', () => {
      const { port } = server.address()
      server.close((error) => error ? reject(error) : resolve(port))
    })
  })
}

async function portOrFallback(preferred) {
  try {
    return await availablePort(preferred)
  } catch (error) {
    if (error.code !== 'EADDRINUSE' && error.code !== 'EACCES') throw error
    return availablePort()
  }
}

async function localPort(rootDir) {
  const portFile = join(rootDir, 'port')
  let previous
  try {
    previous = Number(await readFile(portFile, 'utf8'))
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const preferred = Number.isInteger(previous) && previous >= 1024 && previous <= 65535 ? previous : 0
  const port = await portOrFallback(preferred)
  if (port !== previous) await writeFile(portFile, String(port))
  return port
}

// MCP port per profile: reuses the saved one, otherwise looks for a free
// port starting at 3333 and persists it. Each running profile needs its own.
async function localMcpPort(rootDir) {
  const portFile = join(rootDir, 'mcp-port')
  let previous
  try {
    previous = Number(await readFile(portFile, 'utf8'))
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  if (Number.isInteger(previous) && previous >= 1024 && previous <= 65535) {
    try { return await availablePort(previous) } catch {}
  }
  for (let port = 3333; port <= 3342; port++) {
    try {
      const free = await availablePort(port)
      await writeFile(portFile, String(free))
      return free
    } catch {}
  }
  const free = await availablePort()
  await writeFile(portFile, String(free))
  return free
}

async function loadWindow(webContents, url, firstLoad) {
  let timeout
  try {
    const painted = firstLoad ? new Promise((resolve) => webContents.once('ready-to-show', resolve)) : undefined
    await Promise.race([
      Promise.all([webContents.loadURL(url), painted]),
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(new Error('The page took too long to load.')), 30_000)
      }),
    ])
  } finally {
    clearTimeout(timeout)
  }
}

async function localUrl(profile, { reportProgress, onSoftTimeout, cancelSignal }) {
  const developmentUrl = !app.isPackaged && process.env.THINKIAC_DESKTOP_LOCAL_URL
  if (developmentUrl) {
    const url = new URL(developmentUrl)
    if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || url.username || url.password) {
      throw new Error('Use a development HTTP address on 127.0.0.1 with an explicit port.')
    }
    const ready = await waitForReady({ port: Number(url.port), readinessPath: '/__ready', onSoftTimeout, cancelSignal, onProgress: reportProgress })
    const href = new URL('/view/auth/Login?next=%2Fview%2Fshell%2FIndex', ready).href
    const origin = new URL(ready).origin
    // In dev the runtime is not managed by the Desktop (external process),
    // but it stays registered so it is not started again on each target switch.
    localRuntimes.set(profile.id, { child: null, origin, logPath: null, port: Number(url.port), profile })
    return { url: href, origin, logPath: null }
  }
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    throw new Error('The packaged local runtime requires Windows x64.')
  }
  const rootDir = profileRootDir(userDataDir(), profile)
  const dataDir = profileDataDir(userDataDir(), profile)
  await mkdir(dataDir, { recursive: true })
  const bootedMarker = join(rootDir, '.thinkiac-booted')
  const installed = await ensureRuntime({
    rootDir,
    bundledDir: app.isPackaged ? join(process.resourcesPath, 'runtime-bundle') : undefined,
    onProgress: reportProgress,
  })
  // The profile manifest (a copy of default with the profile name) must
  // exist before startup: the launcher resolves the lock by path
  // (profile.json -> profile.lock.json).
  const { profileFile } = await ensureProfileManifest({
    installedDir: installed.directory,
    rootDir,
    slug: profile.slug,
  })
  // Cold boot (freshly installed runtime, or never booted successfully
  // before) has a 600 s deadline; warm boot, 120 s.
  const coldBoot = installed.freshInstall || !existsSync(bootedMarker)
  const port = await localPort(rootDir)
  const mcpPort = process.env.MCP_PORT ? undefined : await localMcpPort(rootDir)
  const { path: logPath, stream: logStream } = await openRuntimeLog(rootDir)
  // The initial admin is only born on the profile's first boot: the
  // provisionInitialAdmin in auth only creates one when no admin exists.
  let initialAdmin
  if (!existsSync(bootedMarker)) {
    try {
      const password = decryptAdminPassword(safeStorage, profile.adminPasswordEncrypted)
      initialAdmin = { username: profile.adminUsername, email: profile.adminEmail, password, name: profile.adminUsername }
    } catch (error) {
      console.warn(`Could not read the admin password of environment "${profile.name}": ${error.message}`)
    }
  }
  const child = startRuntime({
    directory: installed.directory,
    runtime: installed.runtime,
    port,
    mcpPort,
    dataDir,
    logStream,
    profileFile,
    initialAdmin,
  })
  child.on('error', console.error)
  child.once('close', () => { logStream.end() })
  child.once('exit', () => {
    const current = localRuntimes.get(profile.id)
    if (current?.child === child) {
      localRuntimes.delete(profile.id)
      notifyDashboardProfiles()
    }
  })
  localRuntimes.set(profile.id, { child, origin: null, logPath, port, profile })
  reportProgress({ step: 5, total: 5, message: 'Starting the local runtime…' })
  const ready = await waitForReady({
    port,
    readinessPath: installed.runtime.readinessPath,
    child,
    timeoutMs: resolveReadyTimeout({ coldBoot }),
    onSoftTimeout,
    cancelSignal,
    onProgress: reportProgress,
  })
  await writeFile(bootedMarker, JSON.stringify({ version: installed.runtime.version, at: new Date().toISOString() }, null, 2))
  const origin = new URL(ready).origin
  localRuntimes.get(profile.id).origin = origin
  return { url: new URL('/view/auth/Login?next=%2Fview%2Fshell%2FIndex', ready).href, origin, logPath }
}

// Primary user email: confirmed with the runtime when it is running
// (login with the stored credentials + GET /auth/users); otherwise, what
// was stored when the profile was created.
async function getPrimaryUser(profileId) {
  const profile = findProfile(profileId)
  if (!profile) return null
  const stored = { username: profile.adminUsername, email: profile.adminEmail, source: 'stored' }
  const runtime = localRuntimes.get(profileId)
  if (!runtime?.origin) return stored
  try {
    const password = decryptAdminPassword(safeStorage, profile.adminPasswordEncrypted)
    const login = await fetch(`${runtime.origin}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: profile.adminEmail, password }),
    })
    if (!login.ok) return stored
    const cookie = login.headers.get('set-cookie')
    if (!cookie) return stored
    const usersResponse = await fetch(`${runtime.origin}/auth/users`, {
      headers: { Cookie: cookie.split(';')[0] },
    })
    if (!usersResponse.ok) return stored
    const { users } = await usersResponse.json()
    const admin = (users || []).find((user) => user.role === 'admin') || (users || [])[0]
    if (!admin?.email) return stored
    return { username: admin.username, email: admin.email, id: admin.id, source: 'live' }
  } catch (error) {
    console.warn(`Could not confirm the primary user of environment "${profile.name}": ${error.message}`)
    return stored
  }
}

// --- Reset the admin password (Desktop issue #9, ThinkIac/auth#1) ---------
// Calls POST /auth/change-password on the running profile runtime, using
// the stored admin password as the current password (self-service). The
// runtime revokes every session of the user, so after a successful change
// the stored copy is updated and the user must log in again. The profile
// must be running: this never starts a runtime just for a password change.
async function resetAdminPassword(id, newPassword) {
  const profile = findProfile(id)
  if (!profile) return { ok: false, error: 'Environment not found.' }
  const runtime = localRuntimes.get(id)
  if (!runtime?.origin) {
    return { ok: false, error: 'Start the environment first: the admin password can only be changed while the environment runtime is running.' }
  }
  let currentPassword
  try {
    currentPassword = decryptAdminPassword(safeStorage, profile.adminPasswordEncrypted)
  } catch (error) {
    return { ok: false, error: `Could not read the stored admin password: ${error.message}` }
  }
  try {
    const login = await fetch(`${runtime.origin}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: profile.adminEmail, password: currentPassword }),
    })
    if (!login.ok) {
      return { ok: false, error: 'Could not log in with the stored admin password. Open the environment and check the admin credentials, then try again.' }
    }
    const cookie = login.headers.get('set-cookie')
    if (!cookie) return { ok: false, error: 'The runtime did not return a session. Try again.' }
    const response = await fetch(`${runtime.origin}/auth/change-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie.split(';')[0] },
      body: JSON.stringify({ currentPassword, newPassword }),
    })
    if (response.status === 404 || response.status === 405) {
      return {
        ok: false,
        error: 'This environment runtime is too old to change passwords: update the runtime to a version that includes the password change (ThinkIac/auth#1).',
      }
    }
    if (!response.ok) {
      return { ok: false, error: await changePasswordError(response) }
    }
    await updateStoredAdminPassword({ userDataDir: userDataDir(), safeStorage, id, newPassword })
    profilesStore = await loadProfiles(userDataDir())
    notifyDashboardProfiles()
    return {
      ok: true,
      message: 'Password changed. All sessions were revoked — log in again with the new password.',
    }
  } catch (error) {
    return { ok: false, error: `Could not reach the environment runtime: ${error.message}` }
  }
}

async function changePasswordError(response) {
  let detail = ''
  try {
    const body = await response.json()
    detail = body?.error || body?.message || ''
  } catch {
    try { detail = (await response.text()).slice(0, 200) } catch {}
  }
  if (response.status === 400) return detail || 'The new password was rejected by the runtime. It must be at least 12 characters.'
  if (response.status === 401) return 'Not logged in. Open the profile and log in, then try again.'
  if (response.status === 403) return 'You do not have permission to change this password.'
  return detail || `The runtime refused the password change (${response.status}).`
}

// --- Packages per environment (ThinkIac/pkgmgr) --------------------------
// The app manages each running environment's packages through the
// pkgmgr routes on that environment's own runtime (/pkgmgr/*), with
// the stored admin credentials — the same login the password change
// uses. pkgmgr is what the runtime itself uses: list, enable, disable,
// remove, and zip install with a job the client polls. New installs
// land disabled until the user enables them after review.
//
// GitHub has no install route in the runtime (pkgmgr's git install
// endpoint is intentionally not registered), so a GitHub install
// downloads the repository zipball and feeds it to pkgmgr's zip
// install — same validation, staging and version-choice flow.
async function runtimeAdminCookie(profile) {
  const runtime = localRuntimes.get(profile.id)
  if (!runtime?.origin) {
    return { ok: false, error: 'Start the environment first: packages can only be managed while the environment runtime is running.' }
  }
  let password
  try {
    password = decryptAdminPassword(safeStorage, profile.adminPasswordEncrypted)
  } catch (error) {
    return { ok: false, error: `Could not read the stored admin password: ${error.message}` }
  }
  try {
    const login = await fetch(`${runtime.origin}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: profile.adminEmail, password }),
    })
    if (!login.ok) {
      return { ok: false, error: 'Could not log in with the stored admin password. Open the environment and check the admin credentials, then try again.' }
    }
    const cookie = login.headers.get('set-cookie')
    if (!cookie) return { ok: false, error: 'The runtime did not return a session. Try again.' }
    return { ok: true, origin: runtime.origin, cookie: cookie.split(';')[0] }
  } catch (error) {
    return { ok: false, error: `Could not reach the environment runtime: ${error.message}` }
  }
}

async function pkgmgrRequest(profile, path, { method = 'GET', body, headers = {} } = {}) {
  const session = await runtimeAdminCookie(profile)
  if (!session.ok) return session
  try {
    const response = await fetch(`${session.origin}/pkgmgr${path}`, {
      method,
      headers: { Cookie: session.cookie, ...headers },
      body,
    })
    if (response.status === 404 || response.status === 405) {
      return { ok: false, error: 'This environment runtime is too old for package management: update the runtime to a version that includes pkgmgr.' }
    }
    let data = null
    try { data = await response.json() } catch { data = null }
    if (!response.ok) {
      return { ok: false, error: data?.error || data?.message || `The runtime refused the request (${response.status}).` }
    }
    return { ok: true, data }
  } catch (error) {
    return { ok: false, error: `Could not reach the environment runtime: ${error.message}` }
  }
}

function requireLocalProfile(id) {
  const profile = findProfile(id)
  if (!profile) return { ok: false, error: 'Environment not found.' }
  if (profile.kind === 'cloud') return { ok: false, error: 'Cloud environments have no local packages to manage.' }
  return { ok: true, profile }
}

async function listEnvironmentPackages(id) {
  const checked = requireLocalProfile(id)
  if (!checked.ok) return checked
  const result = await pkgmgrRequest(checked.profile, '/packages')
  if (!result.ok) return result
  const data = result.data || {}
  return {
    ok: true,
    packages: (data.packages || []).map((pkg) => ({
      name: pkg.name,
      status: pkg.status,
      description: pkg.description || '',
      version: pkg.version || '',
      manifestName: pkg.manifestName || '',
      // The image icon is the data URL pkgmgr resolves from the package's
      // package.json "icon" field. iconPreset is not sent by the runtime
      // today (pkgmgr's describePackage does not return it); pass it
      // through defensively so preset icons work if it ever is.
      icon: pkg.icon || null,
      iconPreset: pkg.iconPreset || null,
      protected: Boolean(pkg.protected),
      tags: pkg.tags || [],
      versions: pkg.versions || [],
    })),
    total: data.total ?? (data.packages || []).length,
    active: data.active ?? 0,
    disabled: data.disabled ?? 0,
  }
}

async function setPackageEnabled(id, name, enable, version) {
  const checked = requireLocalProfile(id)
  if (!checked.ok) return checked
  if (!name) return { ok: false, error: 'Package name is required.' }
  const action = enable ? 'enable' : 'disable'
  const result = await pkgmgrRequest(checked.profile, `/packages/${encodeURIComponent(name)}/${action}`, {
    method: 'POST',
    body: version ? JSON.stringify({ version }) : undefined,
    headers: version ? { 'Content-Type': 'application/json' } : {},
  })
  if (!result.ok) return result
  return { ok: true, message: `Package "${name}" was ${enable ? 'enabled' : 'disabled'}.` }
}

async function removeEnvironmentPackage(id, name) {
  const checked = requireLocalProfile(id)
  if (!checked.ok) return checked
  if (!name) return { ok: false, error: 'Package name is required.' }
  const result = await pkgmgrRequest(checked.profile, `/disabled/${encodeURIComponent(name)}`, { method: 'DELETE' })
  if (!result.ok) {
    if (/not found/i.test(result.error)) {
      return { ok: false, error: `Package "${name}" is not disabled yet. Disable it first — only disabled packages can be removed.` }
    }
    return result
  }
  return { ok: true, message: `Package "${name}" was removed.` }
}

async function waitForInstallJob(profile, jobId, { timeoutMs = 120_000 } = {}) {
  const started = Date.now()
  for (;;) {
    const result = await pkgmgrRequest(profile, `/jobs/${encodeURIComponent(jobId)}`)
    if (!result.ok) return result
    const job = result.data || {}
    const state = installJobState(job)
    if (state === 'done') return { ok: true, job }
    if (state === 'error') return { ok: false, error: job.error || 'The install failed.', job }
    if (state === 'choice') return { ok: false, needsChoice: true, job }
    if (Date.now() - started > timeoutMs) {
      return { ok: false, error: 'The install is still running — refresh the package list in a moment.', job }
    }
    await delay(1000)
  }
}

function installJobMessage(job) {
  const name = job?.package?.name
  const notes = (job?.notes || []).join(' ')
  if (job?.package?.status === 'disabled') {
    return `"${name}" was installed but stays disabled until you enable it. ${notes}`.trim()
  }
  return notes || (name ? `Package "${name}" was installed.` : 'Package installed.')
}

async function installPackageFromBuffer(id, buffer, filename) {
  const checked = requireLocalProfile(id)
  if (!checked.ok) return checked
  const session = await runtimeAdminCookie(checked.profile)
  if (!session.ok) return session
  try {
    const form = new FormData()
    form.append('file', new Blob([buffer], { type: 'application/zip' }), filename)
    const response = await fetch(`${session.origin}/pkgmgr/install/zip`, {
      method: 'POST',
      headers: { Cookie: session.cookie },
      body: form,
    })
    if (response.status === 404 || response.status === 405) {
      return { ok: false, error: 'This environment runtime is too old for package management: update the runtime to a version that includes pkgmgr.' }
    }
    let data = null
    try { data = await response.json() } catch { data = null }
    if (!response.ok) {
      return { ok: false, error: data?.error || data?.message || `The runtime refused the upload (${response.status}).` }
    }
    const job = data?.job
    if (!job?.id) return { ok: false, error: 'The runtime did not return an install job.' }
    const waited = await waitForInstallJob(checked.profile, job.id)
    if (waited.ok) return { ok: true, package: waited.job.package, message: installJobMessage(waited.job) }
    return waited
  } catch (error) {
    return { ok: false, error: `Could not reach the environment runtime: ${error.message}` }
  }
}

async function installPackageFromZip(id, zipPath) {
  if (!/\.zip$/i.test(zipPath || '')) return { ok: false, error: 'Only .zip archives are supported.' }
  let buffer
  try {
    buffer = await readFile(zipPath)
  } catch {
    return { ok: false, error: 'Could not read the .zip file.' }
  }
  return installPackageFromBuffer(id, buffer, basename(zipPath))
}

async function installPackageFromGitHub(id, repoInput) {
  const parsed = parseGitHubRepo(repoInput)
  if (parsed.error) return { ok: false, error: parsed.error }
  const { owner, repo } = parsed
  // The repository's default branch, from the GitHub API. Without a
  // token the API allows 60 requests/hour; when it fails (offline or
  // rate-limited) fall back to trying main, then master.
  let branch = null
  try {
    const meta = await fetch(`https://api.github.com/repos/${owner}/${repo}`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'thinkiac-desktop' },
      signal: AbortSignal.timeout(15_000),
    })
    if (meta.ok) {
      branch = (await meta.json()).default_branch || null
    } else if (meta.status === 404) {
      return { ok: false, error: `"${owner}/${repo}" was not found on GitHub.` }
    }
  } catch {
    branch = null
  }
  const candidates = branch ? [branch] : ['main', 'master']
  let buffer = null
  let usedBranch = null
  let lastError = ''
  for (const candidate of candidates) {
    try {
      const response = await fetch(githubZipballUrl({ owner, repo, branch: candidate }), {
        headers: { 'User-Agent': 'thinkiac-desktop' },
        signal: AbortSignal.timeout(120_000),
      })
      if (response.ok) {
        buffer = Buffer.from(await response.arrayBuffer())
        usedBranch = candidate
        break
      }
      lastError = `GitHub responded ${response.status}`
    } catch (error) {
      lastError = error.message
    }
  }
  if (!buffer) {
    return { ok: false, error: `Could not download "${owner}/${repo}" from GitHub: ${lastError || 'unknown error'}. Check the repository name and your connection.` }
  }
  return installPackageFromBuffer(id, buffer, `${repo}-${usedBranch}.zip`)
}

async function chooseInstallVersion(id, jobId, choice) {
  const checked = requireLocalProfile(id)
  if (!checked.ok) return checked
  if (!['installed', 'uploaded', 'cancel'].includes(choice)) return { ok: false, error: 'Unknown choice.' }
  const result = await pkgmgrRequest(checked.profile, `/install/zip/${encodeURIComponent(jobId)}/choice`, {
    method: 'POST',
    body: JSON.stringify({ choice }),
    headers: { 'Content-Type': 'application/json' },
  })
  if (!result.ok) return result
  const job = result.data?.job || result.data || {}
  const state = installJobState(job)
  if (state === 'done') return { ok: true, package: job.package, message: installJobMessage(job) }
  if (state === 'error') return { ok: false, error: job.error || 'The install failed.', job }
  if (state === 'choice') return { ok: false, needsChoice: true, job }
  const waited = await waitForInstallJob(checked.profile, jobId)
  if (waited.ok) return { ok: true, package: waited.job.package, message: installJobMessage(waited.job) }
  return waited
}

// --- Profile detail (issue #6) ---------------------------------------------
// Everything the LocalWP-style detail pane shows. All reads are best
// effort: a profile that never booted has no port, runtime version or log
// yet, and the detail simply reports nulls.

async function readSavedPort(profile) {
  try {
    const port = Number(await readFile(profilePortPath(userDataDir(), profile), 'utf8'))
    return Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : null
  } catch {
    return null
  }
}

async function profileDetail(profile) {
  const rootDir = profileRootDir(userDataDir(), profile)
  const runtime = localRuntimes.get(profile.id)
  const port = runtime?.port ?? await readSavedPort(profile)
  const installed = await installedRuntimeInfo(rootDir)
  let packageCount = null
  try {
    packageCount = packageCountFromLockText(await readFile(profileLockPath(userDataDir(), profile), 'utf8'))
  } catch {}
  const logPath = profileLogPath(userDataDir(), profile)
  return {
    port,
    localUrl: port ? `http://127.0.0.1:${port}` : null,
    origin: runtime?.origin ?? null,
    runtimeVersion: installed?.version ?? null,
    packageCount,
    diskSizeBytes: await directorySize(rootDir, { exclude: new Set(['runtime']) }),
    logPath: existsSync(logPath) ? logPath : null,
  }
}

// --- Stop / restart (issue #5) ---------------------------------------------
// Stops a running profile without deleting it: kills the runtime child,
// closes its content window (if any) and clears the running state. The
// data, port and credentials are kept, so the next start reuses them.

function stopProfileById(id) {
  const runtime = localRuntimes.get(id)
  const rec = windows.get(targetKeyForProfile({ id }))
  if (rec && !rec.win.isDestroyed()) {
    windows.delete(targetKeyForProfile({ id }))
    rec.win.destroy()
  }
  if (runtime?.child) {
    runtime.child.kill()
    // If the runtime ignores the terminate signal, force-kill it shortly
    // after — deletion must not wait on a stuck child.
    const child = runtime.child
    setTimeout(() => {
      try {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
      } catch {}
    }, 3000).unref?.()
  }
  localRuntimes.delete(id)
  if (activeTarget === targetKeyForProfile({ id })) activeTarget = null
  if (lastLocalTarget === targetKeyForProfile({ id })) lastLocalTarget = null
  notifyDashboardProfiles()
  return !!runtime || !!rec
}

// ─── Content windows (BaseWindow + title bar + content) ─────────────────────

function titlebarShouldShow(rec) {
  if (!rec.win || rec.win.isDestroyed()) return false
  if (rec.win.isFullScreen()) return false
  return rec.win.getContentBounds().width >= NARROW_WIDTH
}

function layoutContentWindow(rec) {
  if (!rec.win || rec.win.isDestroyed()) return
  const { width, height } = rec.win.getContentBounds()
  const show = titlebarShouldShow(rec)
  const changed = show !== rec.titlebarVisible
  rec.titlebarVisible = show
  if (show) {
    rec.titlebar.setBounds({ x: 0, y: 0, width, height: TITLEBAR_HEIGHT })
    rec.content.setBounds({ x: 0, y: TITLEBAR_HEIGHT, width, height: height - TITLEBAR_HEIGHT })
    if (changed) rec.titlebar.webContents.send('titlebar:show')
  } else {
    rec.content.setBounds({ x: 0, y: 0, width, height })
    if (changed) {
      // Fade-out on the bar before collapsing its bounds; during the fade
      // the bar covers the top 40px of the content — the "gone here,
      // appears there" with the hub, which fades in at the same time.
      rec.titlebar.webContents.send('titlebar:hide')
      const done = new Promise((resolve) => { rec.titlebarHideResolve = resolve })
      Promise.race([done, delay(350)]).then(() => {
        rec.titlebarHideResolve = null
        if (!rec.win.isDestroyed()) {
          const current = rec.win.getContentBounds()
          rec.titlebar.setBounds({ x: 0, y: 0, width: current.width, height: 0 })
        }
      })
    } else {
      rec.titlebar.setBounds({ x: 0, y: 0, width, height: 0 })
    }
  }
  if (changed) notifyHubState(rec)
  pushTitlebarState(rec)
}

function titlebarStateFor(rec) {
  const isCloud = isCloudTarget(rec.targetKey)
  const cloudEnv = isCloud && rec.targetKey !== 'cloud' ? findProfile(cloudEnvIdForTarget(rec.targetKey)) : null
  const profile = !isCloud ? findProfile(profileIdForTarget(rec.targetKey)) : null
  return {
    targetKey: rec.targetKey,
    label: isCloud ? (cloudEnv?.name ?? 'Cloud') : (profile?.name ?? 'Local'),
    icon: isCloud ? 'cloud' : 'local',
    maximized: rec.win.isMaximized(),
    pinned: rec.win.isAlwaysOnTop(),
  }
}

function pushTitlebarState(rec) {
  if (!rec || rec.win.isDestroyed()) return
  try { rec.titlebar.webContents.send('titlebar:state', titlebarStateFor(rec)) } catch {}
}

function notifyHubState(rec) {
  if (!rec || rec.win.isDestroyed()) return
  try { rec.content.webContents.send('thinkiac:titlebar-state', { titlebarVisible: rec.titlebarVisible }) } catch {}
}

function recordForContentContents(webContents) {
  for (const rec of windows.values()) if (rec.content.webContents === webContents) return rec
  return null
}

function recordForTitlebarContents(webContents) {
  for (const rec of windows.values()) if (rec.titlebar.webContents === webContents) return rec
  return null
}

function createContentWindow(targetKey, bounds, mode, localOriginValue) {
  const win = new BaseWindow({
    width: 1200,
    height: 800,
    ...bounds,
    frame: false,
    show: false,
    roundedCorners: true,
    autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#111111' : '#ffffff',
    minWidth: 480,
    minHeight: 320,
  })
  const content = new WebContentsView({
    webPreferences: {
      preload: join(import.meta.dirname, 'window-preload.cjs'),
      additionalArguments: [
        `--thinkiac-mode=${mode}`,
        `--thinkiac-local-origin=${localOriginValue ?? ''}`,
        ...(CLOUD_ENABLED ? ['--thinkiac-cloud-enabled'] : []),
      ],
      contextIsolation: true,
      sandbox: true,
    },
  })
  const titlebar = new WebContentsView({
    webPreferences: {
      preload: join(import.meta.dirname, 'titlebar-preload.cjs'),
      contextIsolation: true,
      sandbox: true,
    },
  })
  win.contentView.addChildView(content)
  win.contentView.addChildView(titlebar)
  const rec = { win, content, titlebar, targetKey, titlebarVisible: true, titlebarHideResolve: null }
  titlebar.webContents.loadFile(join(import.meta.dirname, 'titlebar.html')).catch(console.error)
  titlebar.webContents.once('did-finish-load', () => pushTitlebarState(rec))
  if (mode === 'cloud' && CLOUD_ENABLED && cloud) cloud.instalarInterceptacaoDeOauth(content.webContents)
  win.on('resize', () => layoutContentWindow(rec))
  win.on('enter-full-screen', () => layoutContentWindow(rec))
  win.on('leave-full-screen', () => layoutContentWindow(rec))
  win.on('maximize', () => { layoutContentWindow(rec); pushTitlebarState(rec) })
  win.on('unmaximize', () => { layoutContentWindow(rec); pushTitlebarState(rec) })
  win.on('close', (event) => {
    if (quitting) return
    // Closing a content window goes back to the dashboard, it does not quit the app.
    event.preventDefault()
    hideContentWindow(rec)
  })
  win.once('closed', () => { if (windows.get(targetKey) === rec) windows.delete(targetKey) })
  layoutContentWindow(rec)
  return rec
}

function hideContentWindow(rec) {
  rec.win.hide()
  if (activeTarget === rec.targetKey) activeTarget = null
  updateMenu()
  showDashboard()
}

function updateMenu() {
  const menu = Menu.buildFromTemplate([
    ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
    { role: 'fileMenu' },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { label: 'Window', submenu: [
      { label: 'Open dashboard', accelerator: 'CmdOrCtrl+Shift+D', click: () => showDashboard() },
      ...(CLOUD_ENABLED ? [{
        label: activeTarget === 'cloud' ? 'Switch to Local' : 'Switch to Cloud',
        accelerator: 'CmdOrCtrl+Shift+L',
        click: () => { void toggleTarget() },
      }] : []),
      { type: 'separator' },
      { role: 'minimize' },
      { role: 'zoom' },
      { role: 'close' },
    ] },
  ])
  Menu.setApplicationMenu(menu)
}

function createModeSplash(parent) {
  const splash = new BrowserWindow({
    parent,
    modal: Boolean(parent),
    ...(parent?.getBounds() ?? { width: 1200, height: 800 }),
    frame: false,
    show: false,
    resizable: false,
    skipTaskbar: true,
    backgroundColor: '#111111',
    webPreferences: { sandbox: true, contextIsolation: true, preload: join(import.meta.dirname, 'splash-preload.cjs') },
  })
  splash.on('close', (event) => { if (!quitting) event.preventDefault() })
  splash.once('ready-to-show', () => { if (!splash.isDestroyed()) splash.show() })
  splash.loadFile(join(import.meta.dirname, 'splash.html')).catch(console.error)
  return splash
}

async function changeTarget(targetKey, url) {
  if (!CLOUD_ENABLED && isCloudTarget(targetKey)) return false
  const source = activeTarget ? windows.get(activeTarget) : null
  let destination = windows.get(targetKey)
  let created = false
  const splash = source && targetKey !== activeTarget ? createModeSplash(source.win) : undefined
  const bootController = new AbortController()
  let softTimeoutShown = false
  lastRuntimeStatus = null
  if (splash) {
    // The splash may still be loading when the first progress event
    // arrives; resend the last status (and the cancel button) when done.
    splash.webContents.once('did-finish-load', () => {
      if (splash.isDestroyed()) return
      if (lastRuntimeStatus) splash.webContents.send('runtime-status', lastRuntimeStatus)
      if (softTimeoutShown) splash.webContents.send('runtime-show-cancel')
    })
  }
  const reportProgress = (progress) => {
    const normalized = typeof progress === 'string'
      ? { step: null, total: null, message: progress }
      : progress
    lastRuntimeStatus = normalized
    if (splash && !splash.isDestroyed()) splash.webContents.send('runtime-status', normalized)
    // The dashboard shows the same progress: starting from the dashboard
    // creates no splash, so without this the dashboard would show
    // nothing for minutes while the first boot installs the runtime.
    const startingId = profileIdForTarget(targetKey)
    if (startingId) {
      startingState.set(startingId, normalized)
      startErrors.delete(startingId)
      notifyDashboardProfiles()
    }
  }
  const onSoftTimeout = () => {
    // The deadline passed, but the child is still alive: do not kill it,
    // keep polling and let the user decide whether to wait or cancel.
    if (quitting) return
    softTimeoutShown = true
    reportProgress({ step: 5, total: 5, message: 'Still installing… the first use can take a few minutes.' })
    if (splash && !splash.isDestroyed()) {
      splash.webContents.send('runtime-show-cancel')
      return
    }
    void dialog.showMessageBox({
      type: 'info',
      title: 'ThinkIac',
      message: 'Still installing the local ThinkIac…',
      detail: 'The first use can take a few minutes. You can keep waiting or cancel.',
      buttons: ['Keep waiting', 'Cancel'],
      cancelId: 0,
    }).then(({ response }) => { if (response === 1) bootController.abort() })
  }
  cancelLocalBoot = () => bootController.abort()
  const profileId = profileIdForTarget(targetKey)
  let bootLogPath
  try {
    if (profileId) {
      const profile = findProfile(profileId)
      if (!profile) throw new Error('Environment not found.')
      if (!localRuntimes.get(profileId)) {
        destination?.win.destroy()
        destination = undefined
        reportProgress({ step: 1, total: 5, message: 'Preparing the local ThinkIac…' })
        const booted = await localUrl(profile, { reportProgress, onSoftTimeout, cancelSignal: bootController.signal })
        url = booted.url
        bootLogPath = booted.logPath
        localOriginForTarget(targetKey, booted.origin)
      }
    }
    if (quitting) return false
    if (!destination) {
      const isCloud = isCloudTarget(targetKey)
      const origin = isCloud ? '' : (localRuntimes.get(profileId)?.origin ?? '')
      destination = createContentWindow(targetKey, source?.win.getNormalBounds(), isCloud ? 'cloud' : 'local', origin)
      created = true
    }
    const entry = url ?? (targetKey === 'cloud' && created ? cloud.urlBase() : undefined)
    if (entry) await loadWindow(destination.content.webContents, entry, created)
    if (quitting) return false
    if (source && destination !== source) {
      destination.win.setBounds(source.win.getNormalBounds())
      if (source.win.isMaximized()) destination.win.maximize()
      else if (destination.win.isMaximized()) destination.win.unmaximize()
      destination.win.setAlwaysOnTop(source.win.isAlwaysOnTop())
    }
    windows.set(targetKey, destination)
    activeTarget = targetKey
    if (profileId) {
      lastLocalTarget = targetKey
      startingState.delete(profileId)
      startErrors.delete(profileId)
      await markProfileUsed(userDataDir(), profileId).catch(() => {})
      profilesStore = await loadProfiles(userDataDir()).catch(() => profilesStore)
    }
    updateMenu()
    if (splash && !splash.isDestroyed()) splash.destroy()
    if (source !== destination) source?.win.hide()
    dashboardWin?.hide()
    if (destination.win.isMinimized()) destination.win.restore()
    destination.win.show()
    destination.win.focus()
    layoutContentWindow(destination)
    pushTitlebarState(destination)
    notifyDashboardProfiles()
    return true
  } catch (error) {
    if (created && !destination.win.isDestroyed()) destination.win.destroy()
    if (profileId) {
      localRuntimes.get(profileId)?.child?.kill()
      localRuntimes.delete(profileId)
    }
    if (splash && !splash.isDestroyed()) splash.destroy()
    if (bootController.signal.aborted) {
      // Cancelled by the user on the splash: go back silently, no error.
      if (!quitting) {
        if (!source) showDashboard()
        else source.win.focus()
      }
      return false
    }
    if (!quitting) {
      // A failed start is visible in the dashboard too — not only in the
      // modal dialog below — with the real error and the log path.
      console.error(`Could not start ${targetKey}: ${error.message}`)
      if (profileId) {
        startingState.delete(profileId)
        startErrors.set(profileId, { message: error.message, logPath: bootLogPath ?? null })
        notifyDashboardProfiles()
      }
      const logPath = profileId ? bootLogPath : undefined
      const detail = error.message + (logPath ? `\n\nLocal runtime logs: ${logPath}` : '')
      if (!source) {
        let response
        const isCloud = isCloudTarget(targetKey)
        const buttons = ['Try again']
        if (logPath) buttons.push('Open logs')
        const alternativeIndex = buttons.length
        const canOpenCloud = CLOUD_ENABLED && !isCloud
        buttons.push(canOpenCloud ? 'Open Cloud' : 'Open dashboard', 'Quit')
        for (;;) {
          const chosen = await dialog.showMessageBox({
            type: 'error',
            title: 'ThinkIac',
            message: isCloud ? 'ThinkIac Cloud did not load.' : 'The local ThinkIac could not start.',
            detail,
            buttons,
            cancelId: buttons.length - 1,
          })
          response = chosen.response
          if (!isCloud && logPath && response === 1) {
            await shell.openPath(logPath)
            continue
          }
          break
        }
        const quitIndex = buttons.length - 1
        if (response === quitIndex) {
          app.quit()
          return false
        }
        if (response === alternativeIndex) {
          if (canOpenCloud) return changeTarget('cloud')
          showDashboard()
          return false
        }
        return changeTarget(targetKey, url)
      }
      const { response } = await dialog.showMessageBox({
        type: 'error',
        title: 'ThinkIac',
        message: profileId ? 'The local ThinkIac could not start.' : 'ThinkIac Cloud did not load.',
        detail,
        buttons: logPath ? ['Open logs', 'OK'] : ['OK'],
        cancelId: logPath ? 1 : 0,
      })
      if (logPath && response === 0) await shell.openPath(logPath)
      source.win.focus()
    }
    return false
  } finally {
    cancelLocalBoot = null
    if (splash && !splash.isDestroyed()) splash.destroy()
  }
}

// Local origin per target (the --thinkiac-local-origin argument is fixed
// when the window is created; here it is only registered for acceptsPage).
const localOrigins = new Map()
function localOriginForTarget(targetKey, origin) {
  localOrigins.set(targetKey, origin)
}

function openTarget(targetKey, url) {
  if (transition) return transition
  if (targetKey === activeTarget) {
    const rec = windows.get(targetKey)
    if (rec) {
      if (rec.win.isMinimized()) rec.win.restore()
      rec.win.show()
      rec.win.focus()
    }
    return true
  }
  transition = changeTarget(targetKey, url).finally(() => { transition = undefined })
  return transition
}

function toggleTarget(explicit) {
  if (!CLOUD_ENABLED) {
    showDashboard()
    return true
  }
  const target = explicit ?? (activeTarget === 'cloud' ? (lastLocalTarget ?? null) : 'cloud')
  if (!target) {
    showDashboard()
    return true
  }
  return openTarget(target)
}

async function focusCloud(url) {
  while (transition) await transition
  if (quitting) return
  transition = changeTarget('cloud', url).finally(() => { transition = undefined })
  await transition
}

// ─── Dashboard ───────────────────────────────────────────────────────────────

function createDashboard() {
  dashboardWin = new BrowserWindow({
    width: 1120,
    height: 720,
    minWidth: 760,
    minHeight: 520,
    frame: true,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#111111' : '#ffffff',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(import.meta.dirname, 'dashboard-preload.cjs'),
      contextIsolation: true,
      sandbox: true,
    },
  })
  dashboardWin.loadFile(join(import.meta.dirname, 'dashboard.html')).catch(console.error)
  dashboardWin.once('ready-to-show', () => { if (!dashboardWin.isDestroyed()) dashboardWin.show() })
  dashboardWin.webContents.once('did-finish-load', () => {
    if (pendingDashboardCreate) {
      pendingDashboardCreate = false
      dashboardWin.webContents.send('dashboard:show-create')
    }
  })
  dashboardWin.on('close', (event) => {
    if (quitting) return
    if (process.platform === 'darwin') {
      event.preventDefault()
      dashboardWin.hide()
    } else {
      // Closing the dashboard quits the app (content windows are hidden,
      // not closed — window-all-closed would never fire).
      app.quit()
    }
  })
  dashboardWin.on('closed', () => { dashboardWin = null })
}

function showDashboard({ create = false } = {}) {
  if (!dashboardWin || dashboardWin.isDestroyed()) createDashboard()
  if (create) {
    if (dashboardWin.webContents.isLoadingMainFrame?.()) {
      // The page is still loading: did-finish-load sends the request.
      pendingDashboardCreate = true
    } else {
      dashboardWin.webContents.send('dashboard:show-create')
    }
  }
  if (dashboardWin.isMinimized()) dashboardWin.restore()
  dashboardWin.show()
  dashboardWin.focus()
}

// One unified list: the fixed Cloud entry first, then every stored
// environment — local ones and cloud ones together, each with a kind
// badge in the UI. A local environment carries its detail, its start
// progress (if it is starting) and its last start error (if it failed).
async function serializeProfiles() {
  const environments = CLOUD_ENABLED ? [{
    id: 'cloud',
    kind: 'cloud',
    name: 'Cloud',
    url: cloud?.urlBase() ?? DEFAULT_CLOUD_URL,
    fixed: true,
    running: false,
    createdAt: null,
    lastUsedAt: null,
  }] : []
  for (const profile of profilesStore.profiles) {
    if (profile.kind === 'cloud') {
      if (!CLOUD_ENABLED) continue
      environments.push({
        id: profile.id,
        slug: profile.slug,
        kind: 'cloud',
        name: profile.name,
        url: profile.cloudUrl,
        fixed: false,
        running: false,
        createdAt: profile.createdAt,
        lastUsedAt: profile.lastUsedAt,
      })
      continue
    }
    environments.push({
      id: profile.id,
      slug: profile.slug,
      kind: 'local',
      name: profile.name,
      base: profile.base,
      createdAt: profile.createdAt,
      lastUsedAt: profile.lastUsedAt,
      adminUsername: profile.adminUsername,
      adminEmail: profile.adminEmail,
      running: localRuntimes.has(profile.id),
      starting: startingState.get(profile.id) ?? null,
      startError: startErrors.get(profile.id) ?? null,
      ...(await profileDetail(profile)),
    })
  }
  return { environments, activeTarget, cloudEnabled: CLOUD_ENABLED }
}

function notifyDashboardProfiles() {
  if (!dashboardWin || dashboardWin.isDestroyed()) return
  serializeProfiles().then((data) => {
    if (dashboardWin && !dashboardWin.isDestroyed()) {
      try { dashboardWin.webContents.send('dashboard:profiles-changed', data) } catch {}
    }
  }).catch(() => {})
}


// --- Cloud environments ----------------------------------------------------
// A cloud environment is a named link, opened in the system browser. The
// link must be identifiably ThinkIac: a thinkiac.cloud host is trusted
// as-is; any other host must serve a page whose title or metadata names
// ThinkIac, checked with a short fetch here in the main process.
async function verifyCloudEnvironmentUrl(raw) {
  const checked = validateCloudEnvironmentUrl(raw)
  if (!checked.valid) return checked
  if (checked.trustedHost) return checked
  try {
    const response = await fetch(checked.url, {
      signal: AbortSignal.timeout(8_000),
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) ThinkIac-Desktop' },
      redirect: 'follow',
    })
    if (!response.ok) return { valid: false, reason: `The link could not be opened (${response.status}).` }
    const html = await response.text()
    if (!hasThinkiacMarker(html)) {
      return { valid: false, reason: 'This link does not look like a ThinkIac page: use a thinkiac.cloud link, or a page that names ThinkIac.' }
    }
    return checked
  } catch (error) {
    return { valid: false, reason: `Could not verify the link: ${error.message}` }
  }
}

async function deleteProfileById(id) {
  // Fast delete: stop the runtime, drop the record and refresh the list
  // immediately. Deleting the data directory (gigabytes of runtime data
  // and databases) happens in the background — the old version awaited
  // it, so the dashboard looked frozen for a long time after confirming.
  const profile = findProfile(id)
  stopProfileById(id)
  const removed = await removeProfileRecord(userDataDir(), id)
  if (!removed) return false
  profilesStore = await loadProfiles(userDataDir())
  updateMenu()
  notifyDashboardProfiles()
  if (profile?.kind !== 'cloud') {
    removeProfileDir(userDataDir(), profile).catch((error) => {
      console.error(`Could not delete the data of environment "${profile.name}": ${error.message}`)
    })
  }
  return true
}

// --- Clone / export / import (issue #8) -------------------------------------
// Export format: a folder, not a .zip. The Desktop has no zip dependency
// (only extract-zip, which cannot create archives), so an export is a
// folder named "<slug>-export" with thinkiac-profile.json (metadata),
// profile.json, profile.lock.json and data/. Import reads that folder
// back. The format is documented in the README.

async function cloneProfileById(id) {
  const profile = findProfile(id)
  if (!profile) throw new Error('Environment not found.')
  if (localRuntimes.has(id)) throw new Error('Stop the environment before cloning it.')
  const record = await createCloneRecord({ userDataDir: userDataDir(), source: profile })
  const sourceRoot = profileRootDir(userDataDir(), profile)
  const destRoot = profileRootDir(userDataDir(), record)
  if (existsSync(sourceRoot)) await copyProfileContents({ sourceRoot, destRoot })
  profilesStore = await loadProfiles(userDataDir())
  notifyDashboardProfiles()
  return record
}

async function exportProfileById(id) {
  const profile = findProfile(id)
  if (!profile) throw new Error('Environment not found.')
  if (localRuntimes.has(id)) throw new Error('Stop the environment before exporting it.')
  const { canceled, filePaths } = await dialog.showOpenDialog(dashboardWin, {
    title: `Export environment "${profile.name}"`,
    buttonLabel: 'Export here',
    properties: ['openDirectory', 'createDirectory'],
  })
  if (canceled || !filePaths?.[0]) return { ok: false, canceled: true }
  const exportDir = join(filePaths[0], `${profile.slug}-export`)
  await rm(exportDir, { recursive: true, force: true })
  await mkdir(exportDir, { recursive: true })
  await writeFile(join(exportDir, 'thinkiac-profile.json'), JSON.stringify(buildExportMetadata(profile), null, 2))
  const sourceRoot = profileRootDir(userDataDir(), profile)
  if (existsSync(sourceRoot)) {
    // copyProfileContents copies the manifest, lock and data; the
    // metadata file above is not part of the profile root, so it stays.
    await copyProfileContents({ sourceRoot, destRoot: exportDir })
  }
  return { ok: true, path: exportDir }
}

async function importProfileFromFolder() {
  const { canceled, filePaths } = await dialog.showOpenDialog(dashboardWin, {
    title: 'Import a ThinkIac environment export',
    buttonLabel: 'Import',
    properties: ['openDirectory'],
  })
  if (canceled || !filePaths?.[0]) return { ok: false, canceled: true }
  const folder = filePaths[0]
  let metadata
  try {
    metadata = JSON.parse(await readFile(join(folder, 'thinkiac-profile.json'), 'utf8'))
  } catch {
    return { ok: false, error: 'This folder is not a ThinkIac profile export.' }
  }
  const checked = validateExportMetadata(metadata)
  if (!checked.valid) return { ok: false, error: checked.reason }
  const record = await createProfileFromExport({
    userDataDir: userDataDir(),
    name: metadata.name,
    base: metadata.base,
    adminUsername: metadata.adminUsername,
    adminEmail: metadata.adminEmail,
    adminPasswordEncrypted: metadata.adminPasswordEncrypted,
  })
  const destRoot = profileRootDir(userDataDir(), record)
  await copyProfileContents({ sourceRoot: folder, destRoot })
  // The copied folder contains the export metadata file; it is not part
  // of a profile root and is removed.
  await rm(join(destRoot, 'thinkiac-profile.json'), { force: true })
  profilesStore = await loadProfiles(userDataDir())
  notifyDashboardProfiles()
  return { ok: true, profile: { id: record.id, name: record.name, slug: record.slug } }
}

// --- Runtime updates (issue #9) ---------------------------------------------

async function checkRuntimeUpdate(id) {
  const profile = findProfile(id)
  if (!profile) throw new Error('Environment not found.')
  const installed = await installedRuntimeInfo(profileRootDir(userDataDir(), profile))
  const latest = await latestRuntimeRelease(() => {})
  const latestVersion = latest.runtime.version
  return {
    installed: installed?.version ?? null,
    latest: latestVersion,
    updateAvailable: !installed || installed.version !== latestVersion,
  }
}

async function updateRuntime(id) {
  const profile = findProfile(id)
  if (!profile) throw new Error('Environment not found.')
  if (localRuntimes.has(id)) throw new Error('Stop the environment before updating its runtime.')
  const rootDir = profileRootDir(userDataDir(), profile)
  // Remove the installed runtime so the next ensureRuntime installs the
  // bundled (or latest available) runtime. The profile data is untouched.
  await rm(join(rootDir, 'runtime'), { recursive: true, force: true })
  const installed = await ensureRuntime({
    rootDir,
    bundledDir: app.isPackaged ? join(process.resourcesPath, 'runtime-bundle') : undefined,
    onProgress: () => {},
  })
  return { ok: true, version: installed.runtime.version }
}

function acceptsPage(event) {
  const rec = activeTarget ? windows.get(activeTarget) : null
  const frame = event.senderFrame
  if (!rec || !frame || frame !== rec.content.webContents.mainFrame || event.sender !== rec.content.webContents) return false
  if (activeTarget === 'cloud') return isCloudUrl(frame.url)
  try { return new URL(frame.url).origin === localOrigins.get(activeTarget) } catch { return false }
}

function showTargetMenu(rec) {
  const template = [
    ...(CLOUD_ENABLED ? [{
      label: 'Cloud — thinkiac.cloud',
      type: 'radio',
      checked: activeTarget === 'cloud',
      click: () => { void openTarget('cloud') },
    }] : []),
    ...profilesStore.profiles.filter((profile) => CLOUD_ENABLED || profile.kind !== 'cloud').map((profile) => ({
      label: `${profile.name} (local environment)`,
      type: 'radio',
      checked: activeTarget === targetKeyForProfile(profile),
      click: () => { void openTarget(targetKeyForProfile(profile)) },
    })),
    { type: 'separator' },
    { label: 'Open dashboard', click: () => showDashboard() },
    { label: 'Create a new environment…', click: () => showDashboard({ create: true }) },
  ]
  Menu.buildFromTemplate(template).popup({ window: rec.win })
}

function registerWindowControls() {
  ipcMain.handle('thinkiac:switch-mode', (event) => acceptsPage(event) && toggleTarget())
  ipcMain.handle('thinkiac:get-titlebar-state', (event) => {
    const rec = recordForContentContents(event.sender)
    return { titlebarVisible: rec?.titlebarVisible ?? false }
  })
  ipcMain.on('win-minimize', (event) => { if (acceptsPage(event)) windows.get(activeTarget).win.minimize() })
  ipcMain.on('win-maximize', (event) => {
    if (!acceptsPage(event)) return
    const win = windows.get(activeTarget).win
    if (win.isMaximized()) win.unmaximize()
    else win.maximize()
  })
  ipcMain.on('win-close', (event) => { if (acceptsPage(event)) windows.get(activeTarget).win.close() })
  ipcMain.handle('win-get-pin', (event) => acceptsPage(event) && windows.get(activeTarget).win.isAlwaysOnTop())
  ipcMain.handle('win-toggle-pin', (event) => {
    if (!acceptsPage(event)) return false
    const win = windows.get(activeTarget).win
    const pinned = !win.isAlwaysOnTop()
    win.setAlwaysOnTop(pinned)
    return pinned
  })
  // Title bar (WebContentsView): the sender is the bar's webContents.
  ipcMain.handle('titlebar:get-state', (event) => {
    const rec = recordForTitlebarContents(event.sender)
    return rec ? titlebarStateFor(rec) : null
  })
  ipcMain.handle('titlebar:minimize', (event) => {
    const rec = recordForTitlebarContents(event.sender)
    if (!rec) return false
    rec.win.minimize()
    return true
  })
  ipcMain.handle('titlebar:maximize', (event) => {
    const rec = recordForTitlebarContents(event.sender)
    if (!rec) return false
    if (rec.win.isMaximized()) rec.win.unmaximize()
    else rec.win.maximize()
    pushTitlebarState(rec)
    return rec.win.isMaximized()
  })
  ipcMain.handle('titlebar:close', (event) => {
    const rec = recordForTitlebarContents(event.sender)
    if (!rec) return false
    rec.win.close()
    return true
  })
  ipcMain.handle('titlebar:toggle-pin', (event) => {
    const rec = recordForTitlebarContents(event.sender)
    if (!rec) return false
    const pinned = !rec.win.isAlwaysOnTop()
    rec.win.setAlwaysOnTop(pinned)
    pushTitlebarState(rec)
    return pinned
  })
  ipcMain.handle('titlebar:open-menu', (event) => {
    const rec = recordForTitlebarContents(event.sender)
    if (!rec) return false
    showTargetMenu(rec)
    return true
  })
  ipcMain.handle('titlebar:hide-done', (event) => {
    const rec = recordForTitlebarContents(event.sender)
    if (rec?.titlebarHideResolve) {
      rec.titlebarHideResolve()
      rec.titlebarHideResolve = null
    }
    return true
  })
  // Cancel comes from the splash (a modal window of the app itself) during local boot.
  ipcMain.handle('runtime-cancel', () => {
    cancelLocalBoot?.()
    return true
  })
}

function registerDashboardControls() {
  const isDashboard = (event) => dashboardWin && !dashboardWin.isDestroyed() && event.sender === dashboardWin.webContents
  ipcMain.handle('dashboard:list-profiles', async (event) => isDashboard(event) && serializeProfiles())
  ipcMain.handle('dashboard:create-profile', async (event, data) => {
    if (!isDashboard(event)) return { ok: false, error: 'Unauthorized origin.' }
    try {
      if (data?.quick) {
        const created = await createQuickProfile({
          userDataDir: userDataDir(),
          safeStorage,
          name: data?.name,
          base: data?.base || 'default',
        })
        profilesStore = await loadProfiles(userDataDir())
        notifyDashboardProfiles()
        return {
          ok: true,
          quick: true,
          profile: { id: created.profile.id, name: created.profile.name, slug: created.profile.slug },
          adminUsername: created.username,
          adminEmail: created.email,
          password: created.password,
        }
      }
      const profile = await createProfile({
        userDataDir: userDataDir(),
        safeStorage,
        name: data?.name,
        base: data?.base || 'default',
        admin: data?.admin || {},
      })
      profilesStore = await loadProfiles(userDataDir())
      notifyDashboardProfiles()
      return { ok: true, profile: { id: profile.id, name: profile.name, slug: profile.slug } }
    } catch (error) {
      return { ok: false, error: error.message, field: error.field, errors: error.errors }
    }
  })
  ipcMain.handle('dashboard:open-cloud', (event) => {
    if (!CLOUD_ENABLED || !isDashboard(event)) return false
    void openTarget('cloud')
    return true
  })
  ipcMain.handle('dashboard:open-profile', (event, id) => {
    if (!isDashboard(event)) return false
    const profile = findProfile(id)
    if (profile?.kind === 'cloud') {
      if (!CLOUD_ENABLED) return false
      // Cloud environments open in their own in-app window with the
      // header, like the fixed Cloud — never in the system browser.
      void openTarget(cloudTargetKeyForProfile(profile), profile.cloudUrl)
      return true
    }
    void openTarget(targetKeyForProfile({ id }))
    return true
  })
  ipcMain.handle('dashboard:create-cloud-environment', async (event, data) => {
    if (!isDashboard(event)) return { ok: false, error: 'Unauthorized origin.' }
    if (!CLOUD_ENABLED) return { ok: false, error: 'Cloud is disabled in this build.' }
    try {
      const checked = await verifyCloudEnvironmentUrl(data?.url)
      if (!checked.valid) return { ok: false, error: checked.reason, field: 'url' }
      const record = await createCloudEnvironment({
        userDataDir: userDataDir(),
        name: data?.name,
        url: checked.url,
      })
      profilesStore = await loadProfiles(userDataDir())
      notifyDashboardProfiles()
      return { ok: true, profile: { id: record.id, name: record.name, slug: record.slug } }
    } catch (error) {
      return { ok: false, error: error.message, field: error.field }
    }
  })
  ipcMain.handle('dashboard:open-cloud-environment', async (event, id) => {
    if (!CLOUD_ENABLED || !isDashboard(event)) return { ok: false, error: 'Cloud is disabled in this build.' }
    const profile = findProfile(id)
    if (!profile || profile.kind !== 'cloud') return { ok: false, error: 'Environment not found.' }
    void openTarget(cloudTargetKeyForProfile(profile), profile.cloudUrl)
    return { ok: true }
  })
  ipcMain.handle('dashboard:stop-profile', async (event, id) => {
    if (!isDashboard(event)) return { ok: false, error: 'Unauthorized origin.' }
    stopProfileById(id)
    return { ok: true }
  })
  ipcMain.handle('dashboard:restart-profile', async (event, id) => {
    if (!isDashboard(event)) return { ok: false, error: 'Unauthorized origin.' }
    stopProfileById(id)
    void openTarget(targetKeyForProfile({ id }))
    return { ok: true }
  })
  ipcMain.handle('dashboard:delete-profile', async (event, id) => {
    if (!isDashboard(event)) return { ok: false, error: 'Unauthorized origin.' }
    try {
      const deleted = await deleteProfileById(id)
      return { ok: deleted }
    } catch (error) {
      return { ok: false, error: error.message }
    }
  })
  ipcMain.handle('dashboard:clone-profile', async (event, id) => {
    if (!isDashboard(event)) return { ok: false, error: 'Unauthorized origin.' }
    try {
      const record = await cloneProfileById(id)
      return { ok: true, profile: { id: record.id, name: record.name, slug: record.slug } }
    } catch (error) {
      return { ok: false, error: error.message }
    }
  })
  ipcMain.handle('dashboard:export-profile', async (event, id) => {
    if (!isDashboard(event)) return { ok: false, error: 'Unauthorized origin.' }
    try {
      return await exportProfileById(id)
    } catch (error) {
      return { ok: false, error: error.message }
    }
  })
  ipcMain.handle('dashboard:import-profile', async (event) => {
    if (!isDashboard(event)) return { ok: false, error: 'Unauthorized origin.' }
    try {
      return await importProfileFromFolder()
    } catch (error) {
      return { ok: false, error: error.message }
    }
  })
  ipcMain.handle('dashboard:open-log', async (event, id) => {
    if (!isDashboard(event)) return { ok: false, error: 'Unauthorized origin.' }
    const profile = findProfile(id)
    if (!profile) return { ok: false, error: 'Environment not found.' }
    const logPath = profileLogPath(userDataDir(), profile)
    if (!existsSync(logPath)) return { ok: false, error: 'This environment has no log yet — start it once first.' }
    await shell.openPath(logPath)
    return { ok: true }
  })
  ipcMain.handle('dashboard:open-profile-folder', async (event, id) => {
    if (!isDashboard(event)) return { ok: false, error: 'Unauthorized origin.' }
    const profile = findProfile(id)
    if (!profile) return { ok: false, error: 'Environment not found.' }
    await shell.openPath(profileRootDir(userDataDir(), profile))
    return { ok: true }
  })
  ipcMain.handle('dashboard:open-in-browser', async (event, id) => {
    if (!isDashboard(event)) return { ok: false, error: 'Unauthorized origin.' }
    const runtime = localRuntimes.get(id)
    if (!runtime?.origin) return { ok: false, error: 'The environment is stopped — start it first.' }
    await shell.openExternal(runtime.origin)
    return { ok: true }
  })
  ipcMain.handle('dashboard:get-primary-user', async (event, id) => {
    if (!isDashboard(event)) return null
    return getPrimaryUser(id)
  })
  ipcMain.handle('dashboard:list-blueprints', async (event) => {
    if (!isDashboard(event)) return []
    return listBlueprints(userDataDir())
  })
  ipcMain.handle('dashboard:save-blueprint', async (event, id, name) => {
    if (!isDashboard(event)) return { ok: false, error: 'Unauthorized origin.' }
    try {
      const profile = findProfile(id)
      if (!profile) return { ok: false, error: 'Environment not found.' }
      const blueprint = await saveBlueprint({
        userDataDir: userDataDir(),
        name: name || `${profile.name} blueprint`,
        base: profile.base,
        sourceProfileId: id,
      })
      profilesStore = await loadProfiles(userDataDir())
      return { ok: true, blueprint: { id: blueprint.id, name: blueprint.name, base: blueprint.base } }
    } catch (error) {
      return { ok: false, error: error.message, field: error.field }
    }
  })
  ipcMain.handle('dashboard:delete-blueprint', async (event, id) => {
    if (!isDashboard(event)) return { ok: false, error: 'Unauthorized origin.' }
    const deleted = await deleteBlueprint(userDataDir(), id)
    profilesStore = await loadProfiles(userDataDir())
    return { ok: !!deleted }
  })
  ipcMain.handle('dashboard:check-runtime-update', async (event, id) => {
    if (!isDashboard(event)) return { ok: false, error: 'Unauthorized origin.' }
    try {
      return { ok: true, ...(await checkRuntimeUpdate(id)) }
    } catch (error) {
      return { ok: false, error: error.message }
    }
  })
  ipcMain.handle('dashboard:update-runtime', async (event, id) => {
    if (!isDashboard(event)) return { ok: false, error: 'Unauthorized origin.' }
    try {
      return await updateRuntime(id)
    } catch (error) {
      return { ok: false, error: error.message }
    }
  })
  ipcMain.handle('dashboard:reset-password', async (event, id, newPassword) => {
    if (!isDashboard(event)) return { ok: false, error: 'Unauthorized origin.' }
    const checked = validatePassword(newPassword)
    if (!checked.valid) return { ok: false, error: checked.reason }
    try {
      return await resetAdminPassword(id, newPassword)
    } catch (error) {
      return { ok: false, error: error.message }
    }
  })
  ipcMain.handle('dashboard:list-packages', async (event, id) => {
    if (!isDashboard(event)) return { ok: false, error: 'Unauthorized origin.' }
    try {
      return await listEnvironmentPackages(id)
    } catch (error) {
      return { ok: false, error: error.message }
    }
  })
  ipcMain.handle('dashboard:package-enable', async (event, id, name, version) => {
    if (!isDashboard(event)) return { ok: false, error: 'Unauthorized origin.' }
    try {
      return await setPackageEnabled(id, name, true, version)
    } catch (error) {
      return { ok: false, error: error.message }
    }
  })
  ipcMain.handle('dashboard:package-disable', async (event, id, name) => {
    if (!isDashboard(event)) return { ok: false, error: 'Unauthorized origin.' }
    try {
      return await setPackageEnabled(id, name, false)
    } catch (error) {
      return { ok: false, error: error.message }
    }
  })
  ipcMain.handle('dashboard:package-remove', async (event, id, name) => {
    if (!isDashboard(event)) return { ok: false, error: 'Unauthorized origin.' }
    try {
      return await removeEnvironmentPackage(id, name)
    } catch (error) {
      return { ok: false, error: error.message }
    }
  })
  ipcMain.handle('dashboard:package-install-zip', async (event, id) => {
    if (!isDashboard(event)) return { ok: false, error: 'Unauthorized origin.' }
    const picked = await dialog.showOpenDialog({
      properties: ['openFile'],
      filters: [{ name: 'Package archive', extensions: ['zip'] }],
    })
    if (picked.canceled || !picked.filePaths[0]) return { ok: false, canceled: true }
    try {
      return await installPackageFromZip(id, picked.filePaths[0])
    } catch (error) {
      return { ok: false, error: error.message }
    }
  })
  ipcMain.handle('dashboard:package-install-github', async (event, id, repo) => {
    if (!isDashboard(event)) return { ok: false, error: 'Unauthorized origin.' }
    try {
      return await installPackageFromGitHub(id, repo)
    } catch (error) {
      return { ok: false, error: error.message }
    }
  })
  ipcMain.handle('dashboard:package-install-choice', async (event, id, jobId, choice) => {
    if (!isDashboard(event)) return { ok: false, error: 'Unauthorized origin.' }
    try {
      return await chooseInstallVersion(id, jobId, choice)
    } catch (error) {
      return { ok: false, error: error.message }
    }
  })
  // App self-update (electron-updater): the app's own releases, distinct
  // from "Update runtime", which updates a profile's runtime.
  ipcMain.handle('dashboard:app-update-status', (event) => {
    if (!isDashboard(event)) return { ok: false, error: 'Unauthorized origin.' }
    return { ok: true, ...appUpdaterState() }
  })
  ipcMain.handle('dashboard:app-update-check', async (event) => {
    if (!isDashboard(event)) return { ok: false, error: 'Unauthorized origin.' }
    if (!appUpdater) return { ok: false, error: 'Self-update is not available.' }
    return { ok: true, ...(await appUpdater.check()) }
  })
  ipcMain.handle('dashboard:app-update-download', async (event) => {
    if (!isDashboard(event)) return { ok: false, error: 'Unauthorized origin.' }
    if (!appUpdater) return { ok: false, error: 'Self-update is not available.' }
    return { ok: true, ...(await appUpdater.download()) }
  })
  ipcMain.handle('dashboard:app-update-restart', (event) => {
    if (!isDashboard(event)) return { ok: false, error: 'Unauthorized origin.' }
    if (!appUpdater) return { ok: false, error: 'Self-update is not available.' }
    return { ok: true, ...appUpdater.restart() }
  })
}

function appUpdaterState() {
  return appUpdater
    ? appUpdater.getState()
    : { status: 'unavailable', currentVersion: app.getVersion(), latestVersion: null, percent: 0, error: 'Portable builds do not self-update yet — download new versions from the releases page.' }
}

function pushAppUpdateState() {
  try { dashboardWin?.webContents.send('dashboard:app-update', appUpdaterState()) } catch {}
}

function receiveLink(url) {
  if (!CLOUD_ENABLED || !url) return
  if (cloud) cloud.tratarDeepLink(url)
  else pendingLink = url
}

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', (_event, argv) => {
    const rec = activeTarget ? windows.get(activeTarget) : null
    const win = rec?.win ?? dashboardWin
    if (win?.isMinimized()) win.restore()
    win?.show()
    win?.focus()
    receiveLink(argv.find((argument) => argument.startsWith('thinkiac://')))
  })
  app.on('activate', () => {
    const rec = activeTarget ? windows.get(activeTarget) : null
    if (rec && !transition) {
      rec.win.show()
      rec.win.focus()
      return
    }
    if (!transition) showDashboard()
  })
  if (CLOUD_ENABLED) app.on('open-url', (event, url) => { event.preventDefault(); receiveLink(url) })
  app.on('window-all-closed', () => {
    // Content windows stay hidden (not closed) when going back to the
    // dashboard; closing the dashboard already calls app.quit().
    if (process.platform !== 'darwin') app.quit()
  })
  app.on('before-quit', () => {
    quitting = true
    cloud?.stopNtfy()
    for (const runtime of localRuntimes.values()) runtime.child?.kill()
  })
  app.whenReady().then(async () => {
    try {
      profilesStore = await loadProfiles(userDataDir())
    } catch (error) {
      console.warn(error.message)
      profilesStore = { version: 1, profiles: [], blueprints: [] }
    }
    if (CLOUD_ENABLED) {
      cloud = createCloudIntegration({ focusCloud: (url) => { void focusCloud(url).catch(console.error) } })
      cloud.registrarProtocolo()
    }
    registerWindowControls()
    registerDashboardControls()
    // Self-update is deferred for portable builds: electron-updater cannot
    // replace a portable .exe in place (it only knows how to install NSIS),
    // and the portable target generates no update manifest. The footer
    // therefore shows only the installed version (see appUpdaterState()).
    // electron/app-update.mjs stays in the tree for a future installer route.
    updateMenu()
    const link = CLOUD_ENABLED ? (pendingLink ?? cloud?.deepLinkDeArgv(process.argv)) : null
    if (!link || !cloud?.tratarDeepLink(link)) showDashboard()
    if (!quitting && CLOUD_ENABLED) cloud?.startNtfy()
  }).catch((error) => { console.error(error); app.quit() })
} else {
  app.quit()
}

