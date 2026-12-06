import { app, BaseWindow, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, safeStorage, shell, WebContentsView } from 'electron'
import { createServer } from 'node:net'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { createCloudIntegration, isCloudUrl } from './cloud.mjs'
import { ensureRuntime, openRuntimeLog, resolveReadyTimeout, startRuntime, waitForReady } from './runtime-manager.mjs'
import {
  createProfile,
  decryptAdminPassword,
  ensureProfileManifest,
  loadProfiles,
  markProfileUsed,
  profileDataDir,
  profileRootDir,
  removeProfileDir,
  removeProfileRecord,
  validatePassword,
} from './profiles.mjs'

// Faixa de título (~40px) com os controlos fora do conteúdo. O shell usa
// height: 100dvh — uma margem CSS no body criaria overflow em baixo — por
// isso a "margem" é ao nível da janela: a faixa é uma WebContentsView e o
// conteúdo tem bounds a começar em y=40. Em fullscreen ou janela estreita
// a faixa some e aparece o hub flutuante dentro da página (fallback).
const TITLEBAR_HEIGHT = 40
const NARROW_WIDTH = 720

let cloud
let dashboardWin = null
let pendingDashboardCreate = false
// targetKey -> { win, content, titlebar, targetKey, titlebarVisible, titlebarHideResolve }
const windows = new Map()
// profileId -> { child, origin, logPath, port, profile }
const localRuntimes = new Map()
let profilesStore = { version: 1, profiles: [] }
let activeTarget = null // 'cloud' | 'local:<profileId>' | null (dashboard)
let lastLocalTarget = null
let transition
let quitting = false
let pendingLink
let lastRuntimeStatus = null
let cancelLocalBoot = null

const userDataDir = () => app.getPath('userData')
const targetKeyForProfile = (profile) => `local:${profile.id}`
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

// Porta MCP por perfil: tenta reutilizar a guardada, senão procura uma
// livre a partir de 3333 e persiste-a. Cada perfil a correr precisa da sua.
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
        timeout = setTimeout(() => reject(new Error('A página demorou demais para carregar.')), 30_000)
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
      throw new Error('Use um endereço HTTP de desenvolvimento em 127.0.0.1 com porta explícita.')
    }
    const ready = await waitForReady({ port: Number(url.port), readinessPath: '/__ready', onSoftTimeout, cancelSignal, onProgress: reportProgress })
    const href = new URL('/view/auth/Login?next=%2Fview%2Fshell%2FIndex', ready).href
    const origin = new URL(ready).origin
    // Em dev o Runtime não é gerido pelo Desktop (processo externo), mas
    // fica registado para não arrancar de novo a cada troca de alvo.
    localRuntimes.set(profile.id, { child: null, origin, logPath: null, port: Number(url.port), profile })
    return { url: href, origin, logPath: null }
  }
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    throw new Error('O runtime local empacotado requer Windows x64.')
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
  // O manifesto do perfil (cópia do default com o nome do perfil) tem de
  // existir antes do arranque: o launcher resolve o lock pelo caminho
  // (profile.json -> profile.lock.json).
  const { profileFile } = await ensureProfileManifest({
    installedDir: installed.directory,
    rootDir,
    slug: profile.slug,
  })
  // Boot frio (Runtime acabado de instalar, ou nunca inicializado com sucesso
  // antes) tem prazo de 600 s; boot quente, 120 s.
  const coldBoot = installed.freshInstall || !existsSync(bootedMarker)
  const port = await localPort(rootDir)
  const mcpPort = process.env.MCP_PORT ? undefined : await localMcpPort(rootDir)
  const { path: logPath, stream: logStream } = await openRuntimeLog(rootDir)
  // O admin inicial só nasce no primeiro boot do perfil: o
  // provisionInitialAdmin do auth só cria se ainda não houver admin.
  let initialAdmin
  if (!existsSync(bootedMarker)) {
    try {
      const password = decryptAdminPassword(safeStorage, profile.adminPasswordEncrypted)
      initialAdmin = { username: profile.adminUsername, email: profile.adminEmail, password, name: profile.adminUsername }
    } catch (error) {
      console.warn(`Não foi possível ler a senha do admin do perfil "${profile.name}": ${error.message}`)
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
  reportProgress({ step: 5, total: 5, message: 'Iniciando Runtime local…' })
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

// E-mail do utilizador primário: confirmado com o runtime quando está a
// correr (login com as credenciais guardadas + GET /auth/users); senão,
// o que ficou guardado na criação do perfil.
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
    console.warn(`Não foi possível confirmar o utilizador primário do perfil "${profile.name}": ${error.message}`)
    return stored
  }
}

// ─── Janelas de conteúdo (BaseWindow + faixa + conteúdo) ─────────────────────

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
      // Fade-out na faixa antes de colapsar os bounds; durante o fade a
      // faixa cobre os 40px de cima do conteúdo — é o "some lá, aparece cá"
      // com o hub, que faz fade-in ao mesmo tempo.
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
  const isCloud = rec.targetKey === 'cloud'
  const profile = !isCloud ? findProfile(profileIdForTarget(rec.targetKey)) : null
  return {
    targetKey: rec.targetKey,
    label: isCloud ? 'Cloud' : (profile?.name ?? 'Local'),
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
      additionalArguments: [`--thinkiac-mode=${mode}`, `--thinkiac-local-origin=${localOriginValue ?? ''}`],
      contextIsolation: true,
      sandbox: true,
    },
  })
  const titlebar = new WebContentsView({
    webPreferences: {
      preload: join(import.meta.dirname, 'titlebar-preload.mjs'),
      contextIsolation: true,
      sandbox: true,
    },
  })
  win.contentView.addChildView(content)
  win.contentView.addChildView(titlebar)
  const rec = { win, content, titlebar, targetKey, titlebarVisible: true, titlebarHideResolve: null }
  titlebar.webContents.loadFile(join(import.meta.dirname, 'titlebar.html')).catch(console.error)
  titlebar.webContents.once('did-finish-load', () => pushTitlebarState(rec))
  if (mode === 'cloud') cloud.instalarInterceptacaoDeOauth(content.webContents)
  win.on('resize', () => layoutContentWindow(rec))
  win.on('enter-full-screen', () => layoutContentWindow(rec))
  win.on('leave-full-screen', () => layoutContentWindow(rec))
  win.on('maximize', () => { layoutContentWindow(rec); pushTitlebarState(rec) })
  win.on('unmaximize', () => { layoutContentWindow(rec); pushTitlebarState(rec) })
  win.on('close', (event) => {
    if (quitting) return
    // Fechar uma janela de conteúdo volta ao dashboard, não sai do app.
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
      { label: 'Abrir dashboard', accelerator: 'CmdOrCtrl+Shift+D', click: () => showDashboard() },
      {
        label: activeTarget === 'cloud' ? 'Mudar para Local' : 'Mudar para Cloud',
        accelerator: 'CmdOrCtrl+Shift+L',
        click: () => { void toggleTarget() },
      },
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
    webPreferences: { sandbox: true, contextIsolation: true, preload: join(import.meta.dirname, 'splash-preload.mjs') },
  })
  splash.on('close', (event) => { if (!quitting) event.preventDefault() })
  splash.once('ready-to-show', () => { if (!splash.isDestroyed()) splash.show() })
  splash.loadFile(join(import.meta.dirname, 'splash.html')).catch(console.error)
  return splash
}

async function changeTarget(targetKey, url) {
  const source = activeTarget ? windows.get(activeTarget) : null
  let destination = windows.get(targetKey)
  let created = false
  const splash = source && targetKey !== activeTarget ? createModeSplash(source.win) : undefined
  const bootController = new AbortController()
  let softTimeoutShown = false
  lastRuntimeStatus = null
  if (splash) {
    // A splash pode ainda estar carregando quando o primeiro progresso chega;
    // reenvia o último status (e o botão de cancelar) quando ela terminar.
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
  }
  const onSoftTimeout = () => {
    // O prazo estourou, mas o filho continua vivo: não mata, continua o
    // polling e deixa o usuário decidir se espera ou cancela.
    if (quitting) return
    softTimeoutShown = true
    reportProgress({ step: 5, total: 5, message: 'Ainda instalando… o primeiro uso pode levar alguns minutos.' })
    if (splash && !splash.isDestroyed()) {
      splash.webContents.send('runtime-show-cancel')
      return
    }
    void dialog.showMessageBox({
      type: 'info',
      title: 'ThinkIac',
      message: 'Ainda instalando o ThinkIac local…',
      detail: 'O primeiro uso pode levar alguns minutos. Você pode continuar aguardando ou cancelar.',
      buttons: ['Continuar aguardando', 'Cancelar'],
      cancelId: 0,
    }).then(({ response }) => { if (response === 1) bootController.abort() })
  }
  cancelLocalBoot = () => bootController.abort()
  const profileId = profileIdForTarget(targetKey)
  let bootLogPath
  try {
    if (profileId) {
      const profile = findProfile(profileId)
      if (!profile) throw new Error('Perfil local não encontrado.')
      if (!localRuntimes.get(profileId)) {
        destination?.win.destroy()
        destination = undefined
        reportProgress({ step: 1, total: 5, message: 'Preparando ThinkIac local…' })
        const booted = await localUrl(profile, { reportProgress, onSoftTimeout, cancelSignal: bootController.signal })
        url = booted.url
        bootLogPath = booted.logPath
        localOriginForTarget(targetKey, booted.origin)
      }
    }
    if (quitting) return false
    if (!destination) {
      const isCloud = targetKey === 'cloud'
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
      // Cancelado pelo usuário na splash: volta em silêncio, sem erro.
      if (!quitting) {
        if (!source) showDashboard()
        else source.win.focus()
      }
      return false
    }
    if (!quitting) {
      const logPath = profileId ? bootLogPath : undefined
      const detail = error.message + (logPath ? `\n\nLogs do Runtime local: ${logPath}` : '')
      if (!source) {
        let response
        const isCloud = targetKey === 'cloud'
        const buttons = isCloud
          ? ['Tentar novamente', 'Abrir dashboard', 'Sair']
          : (logPath ? ['Tentar novamente', 'Abrir logs', 'Abrir Cloud', 'Sair'] : ['Tentar novamente', 'Abrir Cloud', 'Sair'])
        const cloudIndex = isCloud ? -1 : (logPath ? 2 : 1)
        for (;;) {
          const chosen = await dialog.showMessageBox({
            type: 'error',
            title: 'ThinkIac',
            message: isCloud ? 'O ThinkIac Cloud não carregou.' : 'O ThinkIac local não conseguiu iniciar.',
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
        if (isCloud && response === 1) { showDashboard(); return false }
        if (!isCloud && response === cloudIndex) return changeTarget('cloud')
        return changeTarget(targetKey, url)
      }
      const { response } = await dialog.showMessageBox({
        type: 'error',
        title: 'ThinkIac',
        message: profileId ? 'O ThinkIac local não conseguiu iniciar.' : 'O ThinkIac Cloud não carregou.',
        detail,
        buttons: logPath ? ['Abrir logs', 'OK'] : ['OK'],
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

// Origem local por alvo (o argumento --thinkiac-local-origin é fixo na
// criação da janela; aqui só fica registado para o acceptsPage).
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
      preload: join(import.meta.dirname, 'dashboard-preload.mjs'),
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
      // Fechar o dashboard sai do app (as janelas de conteúdo estão
      // escondidas, não fechadas — window-all-closed não chegaria).
      app.quit()
    }
  })
  dashboardWin.on('closed', () => { dashboardWin = null })
}

function showDashboard({ create = false } = {}) {
  if (!dashboardWin || dashboardWin.isDestroyed()) createDashboard()
  if (create) {
    if (dashboardWin.webContents.isLoadingMainFrame?.()) {
      // A página ainda está a carregar: o did-finish-load envia o pedido.
      pendingDashboardCreate = true
    } else {
      dashboardWin.webContents.send('dashboard:show-create')
    }
  }
  if (dashboardWin.isMinimized()) dashboardWin.restore()
  dashboardWin.show()
  dashboardWin.focus()
}

function serializeProfiles() {
  return {
    cloud: { key: 'cloud', label: 'Cloud', url: 'https://thinkiac.cloud' },
    profiles: profilesStore.profiles.map((profile) => ({
      id: profile.id,
      slug: profile.slug,
      name: profile.name,
      base: profile.base,
      createdAt: profile.createdAt,
      lastUsedAt: profile.lastUsedAt,
      adminUsername: profile.adminUsername,
      adminEmail: profile.adminEmail,
      running: localRuntimes.has(profile.id),
    })),
    activeTarget,
  }
}

function notifyDashboardProfiles() {
  if (!dashboardWin || dashboardWin.isDestroyed()) return
  try { dashboardWin.webContents.send('dashboard:profiles-changed', serializeProfiles()) } catch {}
}

async function deleteProfileById(id) {
  const runtime = localRuntimes.get(id)
  if (runtime) {
    runtime.child?.kill()
    localRuntimes.delete(id)
  }
  const rec = windows.get(targetKeyForProfile({ id }))
  if (rec) {
    windows.delete(targetKeyForProfile({ id }))
    if (!rec.win.isDestroyed()) rec.win.destroy()
  }
  const profile = await removeProfileRecord(userDataDir(), id)
  if (profile) await removeProfileDir(userDataDir(), profile)
  profilesStore = await loadProfiles(userDataDir())
  if (activeTarget === targetKeyForProfile({ id })) {
    activeTarget = null
    if (lastLocalTarget === targetKeyForProfile({ id })) lastLocalTarget = null
  }
  updateMenu()
  notifyDashboardProfiles()
  return !!profile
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
    {
      label: 'Cloud — thinkiac.cloud',
      type: 'radio',
      checked: activeTarget === 'cloud',
      click: () => { void openTarget('cloud') },
    },
    ...profilesStore.profiles.map((profile) => ({
      label: `${profile.name} (perfil local)`,
      type: 'radio',
      checked: activeTarget === targetKeyForProfile(profile),
      click: () => { void openTarget(targetKeyForProfile(profile)) },
    })),
    { type: 'separator' },
    { label: 'Abrir dashboard', click: () => showDashboard() },
    { label: 'Criar novo perfil…', click: () => showDashboard({ create: true }) },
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
  // Faixa de título (WebContentsView): o remetente é o webContents da faixa.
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
  // Cancelar vem da splash (janela modal do próprio app) durante o boot local.
  ipcMain.handle('runtime-cancel', () => {
    cancelLocalBoot?.()
    return true
  })
}

function registerDashboardControls() {
  const isDashboard = (event) => dashboardWin && !dashboardWin.isDestroyed() && event.sender === dashboardWin.webContents
  ipcMain.handle('dashboard:list-profiles', (event) => isDashboard(event) && serializeProfiles())
  ipcMain.handle('dashboard:create-profile', async (event, data) => {
    if (!isDashboard(event)) return { ok: false, error: 'Origem não autorizada.' }
    try {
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
    if (!isDashboard(event)) return false
    void openTarget('cloud')
    return true
  })
  ipcMain.handle('dashboard:open-profile', (event, id) => {
    if (!isDashboard(event)) return false
    void openTarget(targetKeyForProfile({ id }))
    return true
  })
  ipcMain.handle('dashboard:delete-profile', async (event, id) => {
    if (!isDashboard(event)) return { ok: false, error: 'Origem não autorizada.' }
    try {
      const deleted = await deleteProfileById(id)
      return { ok: deleted }
    } catch (error) {
      return { ok: false, error: error.message }
    }
  })
  ipcMain.handle('dashboard:get-primary-user', async (event, id) => {
    if (!isDashboard(event)) return null
    return getPrimaryUser(id)
  })
  ipcMain.handle('dashboard:reset-password', async (event, id, newPassword) => {
    if (!isDashboard(event)) return { ok: false, error: 'Origem não autorizada.' }
    const checked = validatePassword(newPassword)
    if (!checked.valid) return { ok: false, error: checked.reason }
    const profile = findProfile(id)
    if (!profile) return { ok: false, error: 'Perfil local não encontrado.' }
    // LIMITAÇÃO VERIFICADA (ThinkIac/auth, main 12ba2a2e): não há rota HTTP
    // de troca de senha — POST /auth/update-user só aceita nome, e-mail,
    // username e role — nem comando CLI no Runtime (bin/think.js só tem
    // engineer:*, start, profile:install e profile:update). O
    // manageUserCommand(db, 'update', { AUTH_USER_ID, AUTH_USER_PASSWORD })
    // existe e é testado no pacote auth (revoga as sessões na troca de
    // senha), mas não tem nenhuma via de invocação externa hoje. O botão
    // fica com o contrato pronto (validação + IPC); falta expor o comando
    // no ThinkIac/auth para o Desktop o chamar.
    return {
      ok: false,
      error: 'O runtime atual não expõe troca de senha: não há rota HTTP nem comando CLI para isso.',
      followUp: 'Follow-up: expor manageUserCommand via rota admin ou comando "think user:update" no ThinkIac/auth; depois o Desktop chama-o com o runtime do perfil a correr.',
    }
  })
}

function receiveLink(url) {
  if (!url) return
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
  app.on('open-url', (event, url) => { event.preventDefault(); receiveLink(url) })
  app.on('window-all-closed', () => {
    // As janelas de conteúdo ficam escondidas (não fechadas) quando se
    // volta ao dashboard; o fecho do dashboard já chama app.quit().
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
      profilesStore = { version: 1, profiles: [] }
    }
    cloud = createCloudIntegration({ focusCloud: (url) => { void focusCloud(url).catch(console.error) } })
    cloud.registrarProtocolo()
    registerWindowControls()
    registerDashboardControls()
    updateMenu()
    const link = pendingLink ?? cloud.deepLinkDeArgv(process.argv)
    if (!link || !cloud.tratarDeepLink(link)) {
      showDashboard()
    }
    if (!quitting) cloud.startNtfy()
  }).catch((error) => { console.error(error); app.quit() })
} else {
  app.quit()
}
