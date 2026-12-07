import { createHash } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, join, relative, resolve } from 'node:path'
import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { pipeline } from 'node:stream/promises'
import { Readable } from 'node:stream'
import extract from 'extract-zip'

export const RELEASES_URL = 'https://api.github.com/repos/ThinkIac/ThinkIac/releases'
const REPOSITORY_URL = 'https://github.com/ThinkIac/ThinkIac'

// The base profile (default) is NOT shipped inside the runtime ZIP: the
// release commit that produced the ZIP predates the profiles/ directory
// in ThinkIac/ThinkIac, and the runtime's own installer reads the
// manifest from a file the caller supplies. The Desktop therefore
// provides the base profile files itself — bundled with the app by
// scripts/prepare-runtime-bundle.mjs, or downloaded from the profile
// distribution (ThinkIac/ThinkIac main) as a fallback.
export const PROFILE_SOURCE_BASE = 'https://raw.githubusercontent.com/ThinkIac/ThinkIac/main/profiles'
export const BASE_PROFILE_FILES = ['default.json', 'default.lock.json']

export function validateBaseProfileFiles(manifestText, lockText) {
  let manifest
  let lock
  try {
    manifest = JSON.parse(manifestText)
  } catch {
    throw new Error('The base profile manifest is not valid JSON.')
  }
  try {
    lock = JSON.parse(lockText)
  } catch {
    throw new Error('The base profile lock is not valid JSON.')
  }
  if (manifest?.version !== 1 || !manifest?.dependencies || typeof manifest.dependencies !== 'object') {
    throw new Error('The base profile manifest is invalid.')
  }
  if (lock?.version !== 1 || !lock?.dependencies || typeof lock.dependencies !== 'object') {
    throw new Error('The base profile lock is invalid.')
  }
  return { manifest, lock }
}

export async function downloadBaseProfileFiles({ fetchFn = fetch } = {}) {
  const fetchText = async (name) => {
    const response = await fetchFn(`${PROFILE_SOURCE_BASE}/${name}`, {
      signal: AbortSignal.timeout(15_000),
      headers: { 'User-Agent': 'ThinkIac-Desktop' },
    })
    if (!response.ok) throw new Error(`Could not download the base profile file ${name} (${response.status}).`)
    return response.text()
  }
  const [manifestText, lockText] = await Promise.all(BASE_PROFILE_FILES.map(fetchText))
  return { manifestText, lockText }
}

// Makes sure <directory>/profiles/default.json + default.lock.json
// exist and are a valid pair, so a local environment can start. Sources,
// in order: the already-installed files, the copy bundled with the app,
// and a download from the ThinkIac profile distribution. Both files are
// always written from the same source, so the manifest and the lock can
// never disagree.
export async function ensureBaseProfileFiles({ directory, bundledDir, fetchFn = fetch }) {
  const profilesDir = join(directory, 'profiles')
  const readInstalled = async (name) => {
    try {
      return await readFile(join(profilesDir, name), 'utf8')
    } catch {
      return null
    }
  }
  let manifestText = await readInstalled('default.json')
  let lockText = await readInstalled('default.lock.json')
  let source = 'installed'
  if (manifestText && lockText) {
    validateBaseProfileFiles(manifestText, lockText)
    return { directory, source }
  }
  if (bundledDir) {
    try {
      manifestText = await readFile(join(bundledDir, 'profiles', 'default.json'), 'utf8')
      lockText = await readFile(join(bundledDir, 'profiles', 'default.lock.json'), 'utf8')
      source = 'bundled'
    } catch {
      manifestText = null
      lockText = null
    }
  }
  if (!manifestText || !lockText) {
    const downloaded = await downloadBaseProfileFiles({ fetchFn })
    manifestText = downloaded.manifestText
    lockText = downloaded.lockText
    source = 'downloaded'
  }
  validateBaseProfileFiles(manifestText, lockText)
  await mkdir(profilesDir, { recursive: true })
  await writeFile(join(profilesDir, 'default.json'), manifestText)
  await writeFile(join(profilesDir, 'default.lock.json'), lockText)
  return { directory, source }
}

// The first boot of the local runtime is cold: extraction, package
// installation and Lógos bootstrap, which on a real Windows machine take
// 3 to 10 minutes under Defender. A warm boot (runtime already installed
// and already booted successfully before) is ready in seconds. When it
// cannot be known, the intermediate timeout is used.
export const COLD_BOOT_TIMEOUT_MS = 600_000
export const WARM_BOOT_TIMEOUT_MS = 120_000
export const UNKNOWN_BOOT_TIMEOUT_MS = 300_000

export function resolveReadyTimeout({ coldBoot } = {}) {
  if (coldBoot === true) return COLD_BOOT_TIMEOUT_MS
  if (coldBoot === false) return WARM_BOOT_TIMEOUT_MS
  return UNKNOWN_BOOT_TIMEOUT_MS
}

// Boot progress in phases the Desktop knows about — the splash shows
// "Installing local runtime (n/5)". Fixed total (5); phases that do not
// apply to a run (e.g. download when the runtime is already installed)
// are simply not emitted. The 1/20 per-package counter does NOT exist
// here: package installation happens inside the runtime and the Desktop
// cannot see it — that would require log markers in the runtime.
export const BOOT_TOTAL_PHASES = 5

function progress(step, message) {
  return { step, total: BOOT_TOTAL_PHASES, message }
}

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function assetByName(release, name) {
  return release.assets?.find((asset) => asset.name === name)
}

export function validateManifest(manifest) {
  const runtime = manifest?.runtime
  assert(manifest?.schemaVersion === 2, 'Incompatible runtime manifest.')
  assert(typeof runtime?.version === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(runtime.version), 'Invalid runtime version.')
  assert(typeof runtime?.entrypoint === 'string' && runtime.entrypoint === 'index.js', 'Unsupported runtime entrypoint.')
  assert(typeof runtime?.readinessPath === 'string' && /^\/(?!\/)[A-Za-z0-9/_-]+$/.test(runtime.readinessPath), 'Invalid runtime readiness path.')
  const platform = runtime.platforms?.['win32-x64']
  assert(platform && typeof platform === 'object', 'This release has no runtime for Windows x64.')
  assert(typeof platform.asset === 'string' && basename(platform.asset) === platform.asset && !platform.asset.includes('\\') && platform.asset.endsWith('.zip'), 'Invalid runtime asset.')
  assert(typeof platform.sha256 === 'string' && /^[a-f0-9]{64}$/i.test(platform.sha256), 'Invalid runtime SHA-256.')
  assert(platform.nodeEntrypoint === 'node/node.exe', 'Invalid runtime Node entrypoint.')
  return { ...runtime, platform }
}

export async function fetchJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000), headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'ThinkIac-Desktop' } })
  if (!response.ok) throw new Error(`Download failed (${response.status}): ${url}`)
  return response.json()
}

export async function latestRuntimeRelease(onProgress) {
  onProgress(progress(1, 'Checking the latest ThinkIac release…'))
  let issue
  for (let page = 1; ; page++) {
    const releases = await fetchJson(`${RELEASES_URL}?per_page=30&page=${page}`)
    assert(Array.isArray(releases), 'Invalid releases response.')
    for (const release of releases) {
      const manifestAsset = assetByName(release, 'runtime-manifest.json')
      if (!manifestAsset?.browser_download_url || release.draft) continue
      try {
        const manifest = await fetchJson(manifestAsset.browser_download_url)
        const runtime = validateManifest(manifest)
        const archiveAsset = assetByName(release, runtime.platform.asset)
        if (archiveAsset?.browser_download_url) return { release, manifest, runtime, archiveUrl: archiveAsset.browser_download_url }
        issue ??= `${release.tag_name || 'untagged'}: The release does not contain ${runtime.platform.asset}.`
      } catch (error) {
        issue ??= `${release.tag_name || 'untagged'}: ${error.message}`
      }
    }
    if (releases.length < 30) break
  }
  throw new Error(`No compatible Windows x64 runtime release was found.${issue ? ` ${issue}` : ''}`)
}

export async function download(url, destination) {
  const response = await fetch(url, { signal: AbortSignal.timeout(300_000), headers: { 'User-Agent': 'ThinkIac-Desktop' }, redirect: 'follow' })
  if (!response.ok || !response.body) throw new Error(`Could not download the runtime (${response.status}).`)
  await pipeline(Readable.fromWeb(response.body), createWriteStream(destination, { flags: 'wx' }))
}

export async function sha256(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

function isInside(parent, candidate) {
  const pathFromParent = relative(resolve(parent), resolve(candidate))
  return pathFromParent !== '' && !pathFromParent.startsWith('..') && !pathFromParent.startsWith('/')
}

function hasRuntimeFiles(directory, runtime) {
  return ['node_modules', runtime.entrypoint, runtime.platform.nodeEntrypoint]
    .every((file) => existsSync(join(directory, file)))
}

async function installedRuntime(directory, runtime) {
  try {
    const marker = JSON.parse(await readFile(join(directory, '.thinkiac-runtime.json'), 'utf8'))
    const installed = runtime ?? validateManifest(marker.manifest)
    if (marker.sha256.toLowerCase() === installed.platform.sha256.toLowerCase() && hasRuntimeFiles(directory, installed)) {
      return { directory, runtime: installed, marker }
    }
  } catch {}
}

// Installed runtime info for one profile rootDir, for the dashboard
// detail and the update check (issue #6 / #9). Returns null when the
// profile has never booted a runtime. The newest installed version wins.
export async function installedRuntimeInfo(rootDir) {
  const runtimeRoot = join(rootDir, 'runtime')
  let entries
  try {
    entries = await readdir(runtimeRoot, { withFileTypes: true })
  } catch {
    return null
  }
  let best = null
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    try {
      const marker = JSON.parse(await readFile(join(runtimeRoot, entry.name, '.thinkiac-runtime.json'), 'utf8'))
      if (typeof marker?.version === 'string' && marker.version) {
        if (!best || marker.version > best.version) {
          best = { version: marker.version, directory: join(runtimeRoot, entry.name), sha256: marker.sha256 ?? null }
        }
      }
    } catch {}
  }
  return best
}

// Total size in bytes of a directory, skipping the excluded top-level
// names (used for the profile data size, without the runtime bundle).
export async function directorySize(dir, { exclude = new Set() } = {}) {
  let total = 0
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return 0
  }
  for (const entry of entries) {
    if (exclude.has(entry.name)) continue
    const path = join(dir, entry.name)
    try {
      if (entry.isDirectory()) total += await directorySize(path, { exclude: new Set() })
      else if (entry.isFile()) total += (await stat(path)).size
    } catch {}
  }
  return total
}

export async function ensureRuntime(options) {
  const installed = await ensureRuntimeInstall(options)
  // The runtime ZIP does not ship the base profile files: without them
  // the environment cannot start ("does not include profiles/default.json").
  // This also repairs runtimes installed by older builds, which extracted
  // fine but never received the profile files.
  await ensureBaseProfileFiles({ directory: installed.directory, bundledDir: options.bundledDir })
  return installed
}

async function ensureRuntimeInstall({ rootDir, bundledDir, onProgress = () => {} }) {
  const runtimeRoot = join(rootDir, 'runtime')
  await mkdir(runtimeRoot, { recursive: true })
  onProgress(progress(1, 'Checking the local runtime…'))
  const manifestPath = bundledDir && join(bundledDir, 'runtime-manifest.json')
  const bundledManifest = manifestPath && existsSync(manifestPath)
    ? JSON.parse(await readFile(manifestPath, 'utf8')) : null
  if (!bundledManifest) {
    for (const item of await readdir(runtimeRoot, { withFileTypes: true })) {
      if (!item.isDirectory() || item.name.startsWith('.')) continue
      const installed = await installedRuntime(join(runtimeRoot, item.name))
      if (installed) return { ...installed, freshInstall: false }
    }
  }
  const { manifest, runtime, archiveUrl } = bundledManifest
    ? { manifest: bundledManifest, runtime: validateManifest(bundledManifest) }
    : await latestRuntimeRelease(onProgress)
  const destination = join(runtimeRoot, runtime.version)
  const installed = await installedRuntime(destination, runtime)
  if (installed) {
    if (!installed.marker.manifest) await writeMarker(destination, manifest, runtime)
    return { ...installed, freshInstall: false }
  }

  // Preserve data written beside older runtime versions and partial installs.
  const target = existsSync(destination) ? `${destination}-${runtime.platform.sha256.slice(0, 12)}` : destination
  const repaired = await installedRuntime(target, runtime)
  if (repaired) return { ...repaired, freshInstall: false }
  const staging = await mkdtemp(join(runtimeRoot, '.staging-'))
  const archive = bundledManifest ? join(bundledDir, runtime.platform.asset) : join(staging, 'runtime.zip')
  try {
    if (!bundledManifest) {
      onProgress(progress(2, 'Downloading the verified runtime…'))
      await download(archiveUrl, archive)
    }
    onProgress(progress(3, 'Verifying the runtime integrity…'))
    assert((await sha256(archive)).toLowerCase() === runtime.platform.sha256.toLowerCase(), 'The runtime SHA-256 check failed.')
    const extractionStartedAt = Date.now()
    onProgress(progress(4, 'Extracting the local runtime…'))
    // extract-zip does not expose byte-level progress. Keep a visible,
    // truthful heartbeat while it is still running so an initial install
    // cannot look frozen at phase 4/5.
    const heartbeat = setInterval(() => {
      const elapsedSeconds = Math.floor((Date.now() - extractionStartedAt) / 1000)
      onProgress(progress(4, `Extracting the local runtime… still working (${elapsedSeconds}s)`))
    }, 1000)
    try {
      await extract(archive, { dir: staging })
    } finally {
      clearInterval(heartbeat)
    }
    const extracted = join(staging, 'thinkiac-runtime')
    assert(isInside(staging, extracted) && hasRuntimeFiles(extracted, runtime), 'The runtime ZIP is incomplete.')
    await writeMarker(extracted, manifest, runtime)
    await rename(extracted, target)
    return { runtime, directory: target, freshInstall: true }
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
}

async function writeMarker(directory, manifest, runtime) {
  await writeFile(join(directory, '.thinkiac-runtime.json'), JSON.stringify({
    version: runtime.version, sha256: runtime.platform.sha256, source: REPOSITORY_URL, manifest,
  }, null, 2))
}

const RUNTIME_LOG_MAX_BYTES = 5 * 1024 * 1024

// Rotating local runtime log in userData: when runtime.log passes the
// limit it becomes runtime.log.1 (only one old generation is kept).
export async function openRuntimeLog(logDir, { maxBytes = RUNTIME_LOG_MAX_BYTES } = {}) {
  await mkdir(logDir, { recursive: true })
  const path = join(logDir, 'runtime.log')
  try {
    const { size } = await stat(path)
    if (size >= maxBytes) {
      await rm(join(logDir, 'runtime.log.1'), { force: true })
      await rename(path, join(logDir, 'runtime.log.1'))
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const stream = createWriteStream(path, { flags: 'a' })
  stream.write(`--- ThinkIac Desktop — local runtime log (${new Date().toISOString()}) ---\n`)
  return { path, stream }
}

// Runtime process environment, separated so it is testable without spawn.
export function buildRuntimeEnv({ port, mcpPort, dataDir, profileFile, initialAdmin }) {
  return {
    ...process.env,
    PORT: String(port),
    HOST: '127.0.0.1',
    MCP_HOST: '127.0.0.1',
    ...(mcpPort && { MCP_PORT: String(mcpPort) }),
    MCP_ALLOW_REMOTE: '0',
    THINKIAC_DESKTOP: '1',
    THINKIAC_DATA_DIR: dataDir,
    LOGOS_DATA_DIR: dataDir,
    // The profile is a file path (the launcher resolves the lock by
    // manifest path: profile.json -> profile.lock.json).
    ...(profileFile ? { THINKIAC_PROFILE: profileFile } : {}),
    // The initial admin is only born on the profile's first boot: the
    // provisionInitialAdmin in auth only creates one when no admin exists.
    ...(initialAdmin ? {
      INITIAL_AUTH_USER: initialAdmin.username,
      INITIAL_AUTH_EMAIL: initialAdmin.email,
      INITIAL_AUTH_PASSWORD: initialAdmin.password,
      INITIAL_AUTH_NAME: initialAdmin.name || initialAdmin.username,
    } : {}),
  }
}

export function startRuntime({ directory, runtime, port, mcpPort, dataDir, logStream, profileFile, initialAdmin }) {
  const entrypoint = join(directory, runtime.entrypoint)
  const child = spawn(join(directory, runtime.platform.nodeEntrypoint), [entrypoint], {
    cwd: directory,
    env: buildRuntimeEnv({ port, mcpPort, dataDir, profileFile, initialAdmin }),
    stdio: 'pipe',
    windowsHide: true
  })
  child.stdout?.on('data', (data) => { console.log(`[runtime] ${data}`); logStream?.write(data) })
  child.stderr?.on('data', (data) => { console.error(`[runtime] ${data}`); logStream?.write(data) })
  return child
}

// Waits for the local runtime readiness. The timeout (timeoutMs) is a soft
// deadline: when it expires, onSoftTimeout is called once and polling
// CONTINUES with the child alive — nothing is killed here. Waiting only
// ends when the runtime is ready, the child exits/errors, or cancelSignal
// is aborted (only then should the caller kill the child).
export async function waitForReady({ port, readinessPath, child, timeoutMs = UNKNOWN_BOOT_TIMEOUT_MS, onSoftTimeout, cancelSignal, onProgress = () => {} }) {
  const url = `http://127.0.0.1:${port}${readinessPath}`
  const controller = new AbortController()
  const onError = (error) => controller.abort(error)
  const onExit = (code, signal) => controller.abort(new Error(`The local runtime exited during startup (${signal ?? code}).`))
  const onCancel = () => controller.abort(cancelSignal?.reason ?? new Error('The local runtime startup was cancelled.'))
  child?.once('error', onError)
  child?.once('exit', onExit)
  cancelSignal?.addEventListener('abort', onCancel, { once: true })
  const softDeadline = setTimeout(() => { onSoftTimeout?.() }, timeoutMs)
  const { signal } = controller
  try {
    if (child && (child.exitCode !== null || child.signalCode !== null)) onExit(child.exitCode, child.signalCode)
    onProgress(progress(5, 'Waiting for the local runtime to respond…'))
    for (;;) {
      signal.throwIfAborted()
      try {
        const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.any([signal, AbortSignal.timeout(2_000)]) })
        if (response.ok && (await response.json()).ready === true) return url
        await response.body?.cancel().catch(() => {})
      } catch {}
      await delay(250, undefined, { signal })
    }
  } catch (error) {
    throw signal.reason ?? error
  } finally {
    clearTimeout(softDeadline)
    cancelSignal?.removeEventListener('abort', onCancel)
    child?.off('error', onError)
    child?.off('exit', onExit)
  }
}
