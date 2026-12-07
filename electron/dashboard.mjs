// Dashboard renderer, Black & White theme: one unified list of
// environments (local and cloud together) in a dark sidebar, and the
// detail of the selected environment in a dark content area. Icons are
// inline Lucide (https://lucide.dev) paths — stroke only, 24x24 grid.
// Creating a local environment is one click by default; the admin can be
// set manually instead. A cloud environment is a validated ThinkIac link.
import { filterPackages, packageInitial, paginatePackages, resolvePackageIcon } from './packages.mjs'

const environmentListEl = document.getElementById('environment-list')
const detailEl = document.getElementById('detail')
const createPanel = document.getElementById('create-panel')
const createError = document.getElementById('create-error')
const showCreateButton = document.getElementById('show-create')
const importButton = document.getElementById('import-profile')
const appUpdateEl = document.getElementById('app-update')
const createSubmit = document.getElementById('create-submit')
const createCancel = document.getElementById('create-cancel')
const cloudOption = document.getElementById('cloud-option')
const cloudToggle = document.getElementById('cloud-toggle')
const cloudFields = document.getElementById('cloud-fields')
const localFields = document.getElementById('local-fields')
const manualAdminCheckbox = document.getElementById('profile-manual-admin')
const adminFields = document.getElementById('admin-fields')
const quickHint = document.getElementById('quick-hint')
const quickResult = document.getElementById('quick-result')

// If the bridge is missing (preload did not load), fail visibly instead
// of dying silently halfway and leaving dead buttons.
if (typeof window.dashboard === 'undefined') {
  detailEl.innerHTML = '<p class="empty">Could not connect to the main process (dashboard bridge missing). Close and reopen ThinkIac.</p>'
  throw new Error('window.dashboard missing: the preload did not load.')
}

// Lucide icons (ISC, https://lucide.dev): 24x24, stroke currentColor.
const ICONS = {
  play: '<polygon points="6 3 20 12 6 21 6 3"/>',
  square: '<rect width="18" height="18" x="3" y="3" rx="2"/>',
  rotateCw: '<path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/>',
  cloud: '<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/>',
  server: '<rect width="20" height="8" x="2" y="2" rx="2" ry="2"/><rect width="20" height="8" x="2" y="14" rx="2" ry="2"/><line x1="6" x2="6.01" y1="6" y2="6"/><line x1="6" x2="6.01" y1="18" y2="18"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  fileText: '<path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/><path d="M10 9H8"/><path d="M16 13H8"/><path d="M16 17H8"/>',
  external: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  lock: '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  refresh: '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" x2="12" y1="15" y2="3"/>',
  bookmark: '<path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>',
  package: '<path d="m7.5 4.27 9 5.15"/><path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" x2="12" y1="3" y2="15"/>',
  more: '<circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/>',
  terminal: '<path d="m4 17 6-6-6-6M12 19h8"/>',
  settings: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.38a2 2 0 0 0-.73-2.73l-.15-.09a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1-1-1.74l.15-.09a2 2 0 0 1 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2Z"/><circle cx="12" cy="12" r="3"/>',
  layers: '<path d="M12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83z"/><path d="M2 12a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 12"/><path d="M2 17a1 1 0 0 0 .58.91l8.6 3.91a2 2 0 0 0 1.65 0l8.58-3.9A1 1 0 0 0 22 17"/>',
  code: '<path d="m16 18 6-6-6-6M8 6l-6 6 6 6"/>',
  workflow: '<rect width="8" height="8" x="3" y="3" rx="2"/><path d="M7 11v4a2 2 0 0 0 2 2h2"/><rect width="8" height="8" x="13" y="13" rx="2"/>',
  calendar: '<path d="M8 2v4M16 2v4M3 10h18"/><rect width="18" height="18" x="3" y="4" rx="2"/>',
  folderOpen: '<path d="m6 14 1.5-2.9A2 2 0 0 1 9.27 10h11.46a2 2 0 0 1 1.81 2.85l-1.17 2.7A2 2 0 0 1 19.54 17H6.46a2 2 0 0 1-1.81-2.85Z"/><path d="M6 14V4a2 2 0 0 1 2-2h4l2 3h4a2 2 0 0 1 2 2v3"/>',
}

function icon(name, size = 15) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name] || ''}</svg>`
}

let environments = []
let blueprints = []
let selected = 'cloud' // 'cloud' | environment id | 'create'
let lastCreatedProfileId = null
let resetOpen = false
let moreMenuOpen = false
const dismissedStartErrors = new Set()
// Per-environment packages (ThinkIac/pkgmgr): the runtime's own
// package list for the selected environment, loaded lazily while it
// is running. Kept per environment id so switching back restores the
// last known list without refetching.
const packagesByEnv = new Map()
// Package icons that failed to load (key `${envId}:${name}`): render the
// initial letter instead of retrying the broken image on every render.
const failedPackageIcons = new Set()

const esc = (value) => String(value ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;')

function formatLastUsed(iso) {
  if (!iso) return 'never used'
  try {
    return `last used ${new Date(iso).toLocaleString('en-US')}`
  } catch {
    return ''
  }
}

function formatBytes(bytes) {
  const value = Number(bytes) || 0
  if (value < 1024) return `${value} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let size = value / 1024
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit += 1
  }
  return `${size.toFixed(size < 10 ? 1 : 0)} ${units[unit]}`
}

async function copyText(text, button) {
  try {
    await navigator.clipboard.writeText(text)
    if (button) {
      const label = button.textContent
      button.textContent = 'Copied'
      setTimeout(() => { button.textContent = label }, 2000)
    }
  } catch {
    alert(text)
  }
}

function hostOf(url) {
  try {
    return new URL(url).hostname
  } catch {
    return url || ''
  }
}

function renderSidebar() {
  environmentListEl.innerHTML = environments.length
    ? environments.map((env) => {
      const isCloud = env.kind === 'cloud'
      const dot = isCloud ? 'cloud' : (env.starting ? 'starting' : (env.running ? 'running' : ''))
      const meta = isCloud
        ? hostOf(env.url)
        : (env.starting ? 'starting…' : (env.running ? 'running' : 'stopped'))
      return `
  <button type="button" class="side-item${selected === env.id ? ' selected' : ''}" data-select="${esc(env.id)}">
    <span class="dot ${dot}"></span>
    <span class="item-icon">${icon(isCloud ? 'cloud' : 'server', 15)}</span>
    <span class="item-text">
      <span class="item-name">${esc(env.name)}</span>
      <span class="item-meta">${esc(meta)}</span>
    </span>
    <span class="badge">${isCloud ? 'Cloud' : 'Local'}</span>
  </button>`
    }).join('')
    : '<p style="padding: 4px 16px; font-size: 12px; color: var(--muted);">No environments yet.</p>'
}

function cloudDetail(env) {
  const fixed = env.fixed
  return `
  <p class="eyebrow">Cloud environment</p>
  <h1>${esc(env.name)} <span class="status cloud"><span class="dot"></span>${fixed ? 'Always available' : 'Cloud link'}</span></h1>
  <p class="subtitle">${fixed ? 'Your agents in the cloud, at thinkiac.cloud.' : 'A ThinkIac page, opened in its own window.'}</p>
  <div class="actions">
    ${fixed
      ? `<button type="button" class="primary" data-action="open-cloud">${icon('cloud')} Open Cloud</button>`
      : `<button type="button" class="primary" data-action="open-cloud-environment">${icon('cloud')} Open</button>`}
    ${fixed ? '' : `<button type="button" class="danger" data-action="delete">${icon('trash')} Delete</button>`}
  </div>
  <p class="section-title">Overview</p>
  <div class="info">
    <div class="info-row"><span class="label">Address</span><span class="value"><code>${esc(env.url)}</code></span></div>
    ${fixed ? '<div class="info-row"><span class="label">Account</span><span class="value">Your Cloud account — sign in happens in the browser.</span></div>' : ''}
  </div>`
}

function localDetail(env) {
  const running = env.running
  const starting = env.starting
  const startError = env.startError && !dismissedStartErrors.has(env.id) ? env.startError : null
  const status = starting
    ? '<span class="status starting"><span class="dot"></span>Starting</span>'
    : `<span class="status${running ? ' running' : ''}"><span class="dot"></span>${running ? 'Running' : 'Stopped'}</span>`
  return `
  <p class="eyebrow">Environment</p>
  <h1>${esc(env.name)} ${status}</h1>
  <p class="subtitle">base <code>${esc(env.base)}</code> · ${esc(formatLastUsed(env.lastUsedAt))}</p>
  <div class="actions">
    <button type="button" class="primary icon-btn" data-action="open" title="${running ? 'Open' : 'Start'}" aria-label="${running ? 'Open' : 'Start'}" ${starting ? 'disabled' : ''}>${icon('play')}</button>
    ${running ? `<button type="button" class="icon-btn" data-action="stop" title="Stop" aria-label="Stop">${icon('square')}</button><button type="button" class="icon-btn" data-action="restart" title="Restart" aria-label="Restart">${icon('rotateCw')}</button>` : ''}
    <button type="button" class="danger icon-btn" data-action="delete" title="Delete" aria-label="Delete">${icon('trash')}</button>
    <button type="button" class="icon-btn" data-action="open-log" title="Logs" aria-label="Logs">${icon('fileText')}</button>
    <button type="button" class="icon-btn" data-action="open-folder" title="Workspace" aria-label="Workspace">${icon('folder')}</button>
    <span class="menu-wrap">
      <button type="button" class="icon-btn" data-action="toggle-more" aria-haspopup="true" aria-expanded="${moreMenuOpen}" aria-label="More actions">${icon('more')}</button>
      <span class="menu" data-more-menu ${moreMenuOpen ? '' : 'hidden'}>
        <button type="button" data-action="save-blueprint">${icon('bookmark')} Save as Blueprint</button>
        <button type="button" data-action="clone">${icon('copy')} Clone</button>
        <button type="button" data-action="export">${icon('download')} Export</button>
      </span>
    </span>
  </div>
  ${starting ? `<div class="banner progress"><span class="spinner"></span><span class="banner-text">Starting… ${starting.step && starting.total ? `(${starting.step}/${starting.total}) ` : ''}${esc(starting.message || '')} The first start can take a few minutes.</span></div>` : ''}
  ${startError ? `<div class="banner error"><span class="banner-text">Could not start: ${esc(startError.message)}${startError.logPath ? `<br><code>${esc(startError.logPath)}</code>` : ''}</span><button type="button" data-action="open-log">View logs</button><button type="button" data-action="dismiss-start-error" aria-label="Dismiss">${icon('x')}</button></div>` : ''}
  <p class="section-title">Overview</p>
  <div class="info">
    <div class="info-row"><span class="label">Local URL</span><span class="value">${env.localUrl ? `<code>${esc(env.localUrl)}</code> <button type="button" data-action="copy-url" data-value="${esc(env.localUrl)}">${icon('copy')} Copy</button>${running ? ` <button type="button" data-action="open-browser">${icon('external')} Open in browser</button>` : ''}` : 'Not started yet'}</span></div>
    <div class="info-row"><span class="label">Runtime version</span><span class="value">${env.runtimeVersion ? `<code>${esc(env.runtimeVersion)}</code>` : 'Not installed yet'}</span></div>
    <div class="info-row"><span class="label">Packages</span><span class="value">${env.packageCount == null ? 'Unknown' : esc(env.packageCount)}</span></div>
    <div class="info-row"><span class="label">Data size</span><span class="value">${esc(formatBytes(env.diskSizeBytes))}</span></div>
    <div class="info-row"><span class="label">Base</span><span class="value"><code>${esc(env.base)}</code></span></div>
    <div class="info-row"><span class="label">Admin</span><span class="value" data-admin-line><code>${esc(env.adminUsername)}</code> · ${esc(env.adminEmail)}<span class="row-actions"><button type="button" data-action="reset">${icon('lock')} Reset password</button></span></span></div>
    <div class="info-row"><span class="label">Last used</span><span class="value">${esc(formatLastUsed(env.lastUsedAt))}</span></div>
    <div class="info-row"><span class="label">Status</span><span class="value">${starting ? 'Starting' : (running ? 'Running' : 'Stopped')}</span></div>
  </div>
  <div class="reset-form" data-reset-form ${resetOpen ? '' : 'hidden'}>
    <p class="note">The environment must be running. The new password must be at least 12 characters. Changing it invalidates all sessions — you will need to log in again with the new password.</p>
    <div class="field">
      <label>New password</label>
      <input type="password" data-reset-password autocomplete="new-password" placeholder="New admin password">
    </div>
    <div class="field">
      <label>Confirm new password</label>
      <input type="password" data-reset-password-confirm autocomplete="new-password" placeholder="Repeat the new password">
    </div>
    <div class="actions" style="margin-bottom:0;">
      <button type="button" class="primary" data-action="reset-submit">Save new password</button>
      <button type="button" data-action="reset-cancel">Cancel</button>
    </div>
    <p class="result" data-reset-result hidden></p>
  </div>
  <p class="section-title">Runtime</p>
  <div class="actions" style="margin-top:0;">
    <button type="button" data-action="check-update">${icon('refresh')} Check for updates</button>
    <button type="button" data-action="update-runtime" ${running ? 'disabled title="Stop the environment first"' : ''}>${icon('download')} Update runtime</button>
  </div>
  <p class="result" data-update-result hidden></p>
  <p class="section-title">Packages</p>
  ${packagesBlock(env)}`
}


// --- Packages (per environment, ThinkIac/pkgmgr) ---------------------------
// --- Packages (per environment, ThinkIac/pkgmgr) ---------------------------
// Each row shows the package icon the same way the runtime does: the
// image from the package's package.json "icon" field (pkgmgr resolves it
// into a data URL), then its "iconPreset" Lucide icon, then the first
// letter of the package name — see resolvePackageIcon in packages.mjs.
// The list is paginated (10 per page) because an environment can have
// well over a hundred packages; search filters first, then pagination
// applies to the filtered list.
function packageIconHtml(pkg, envId) {
  const resolved = resolvePackageIcon(pkg)
  if (resolved.type === 'image' && !failedPackageIcons.has(`${envId}:${pkg.name}`)) {
    return `<img src="${esc(resolved.src)}" alt="" data-package-icon="${esc(pkg.name)}" data-package-env="${esc(envId)}">`
  }
  if (resolved.type === 'preset') {
    return icon(resolved.icon, 18)
  }
  return ''
}

function packageRow(pkg, envId) {
  const disabled = pkg.status === 'disabled'
  const statusBadge = `<span class="status${disabled ? '' : ' running'}"><span class="dot"></span>${disabled ? 'Disabled' : 'Active'}</span>`
  const actions = pkg.protected
    ? '<span class="pkg-side"><span style="color: var(--muted); font-size: 12px;">Core package</span></span>'
    : disabled
      ? `<span class="pkg-side"><button type="button" data-action="packages-enable" data-name="${esc(pkg.name)}" data-version="${esc(pkg.versions?.at(-1)?.folder || '')}">Enable</button><button type="button" class="danger" data-action="packages-remove" data-name="${esc(pkg.name)}">Remove</button></span>`
      : `<span class="pkg-side"><button type="button" data-action="packages-disable" data-name="${esc(pkg.name)}">Disable</button></span>`
  return `<div class="pkg-row${disabled ? ' disabled' : ''}">
    <span class="pkg-icon">${packageIconHtml(pkg, envId)}<span class="pkg-icon-initial">${esc(packageInitial(pkg))}</span></span>
    <span class="pkg-main">
      <span class="pkg-name"><code>${esc(pkg.name)}</code>${pkg.version ? ` <code>v${esc(pkg.version)}</code>` : ''} ${statusBadge}</span>
      <span class="pkg-desc">${esc(pkg.description || pkg.manifestName || 'No description provided.')}</span>
    </span>
    ${actions}
  </div>`
}

// The list + pager only: re-rendered on search input so the search field
// itself keeps focus.
function packagesBody(state, env) {
  const visible = filterPackages(state.packages || [], state.query || '')
  const page = paginatePackages(visible, state.page || 1)
  const rows = page.items.length
    ? page.items.map((pkg) => packageRow(pkg, env.id)).join('')
    : '<div class="pkg-row"><span class="pkg-main"><span class="pkg-desc">No packages match this search.</span></span></div>'
  const pager = page.total === 0 ? '' : `<div class="pkg-pager">
    <span class="pager-info">Showing ${page.start}–${page.end} of ${page.total} package${page.total === 1 ? '' : 's'}${page.pageCount > 1 ? ` · Page ${page.page} of ${page.pageCount}` : ''}</span>
    ${page.pageCount > 1 ? `<button type="button" data-action="packages-prev-page" ${page.page <= 1 ? 'disabled' : ''}>Previous</button>
    <button type="button" data-action="packages-next-page" ${page.page >= page.pageCount ? 'disabled' : ''}>Next</button>` : ''}
  </div>`
  return `<div class="info" data-packages-list>${rows}</div>${pager}`
}

function packagesBlock(env) {
  if (!env.running) {
    return '<p class="empty" style="padding: 0;">Start the environment to manage its packages.</p>'
  }
  const state = packagesByEnv.get(env.id)
  if (!state || state.status === 'loading') {
    return '<p class="empty" style="padding: 0;">Loading packages…</p>'
  }
  if (state.status === 'error') {
    return `<p class="result error">${esc(state.error)}</p><div class="actions" style="margin-top: 0;"><button type="button" data-action="packages-refresh">Retry</button></div>`
  }
  const notice = state.notice
    ? `<p class="result ${state.notice.kind === 'error' ? 'error' : 'ok'}">${esc(state.notice.text)}</p>`
    : ''
  const choice = state.job?.status === 'choice' && state.job.conflict
    ? `<div class="reset-form" style="margin-top: 12px;">
      <p class="note">Version conflict for <code>${esc(state.job.conflict.name)}</code>: the installed version is ${esc(state.job.conflict.installedVersion || 'unknown')} and the uploaded ZIP has ${esc(state.job.conflict.uploadedVersion || 'unknown')}.</p>
      <div class="actions" style="margin-bottom: 0;">
        <button type="button" data-action="packages-choice" data-choice="uploaded" data-job="${esc(state.job.id)}">Activate ZIP version</button>
        <button type="button" data-action="packages-choice" data-choice="installed" data-job="${esc(state.job.id)}">Keep installed version</button>
        <button type="button" data-action="packages-choice" data-choice="cancel" data-job="${esc(state.job.id)}">Cancel</button>
      </div>
    </div>`
    : ''
  return `<div class="field" style="margin-bottom: 10px;"><input type="search" data-packages-search placeholder="Search packages…" value="${esc(state.query || '')}"></div>
  <div class="actions" style="margin-top: 0;">
    <button type="button" data-action="packages-install-zip">${icon('upload')} Install ZIP…</button>
    <button type="button" data-action="packages-install-github">${icon('download')} Install from GitHub</button>
    <button type="button" data-action="packages-refresh">${icon('refresh')} Refresh</button>
  </div>
  <div class="field"><label>GitHub repository</label><input type="text" data-github-repo placeholder="owner/repo or https://github.com/owner/repo"></div>
  <p class="hint" style="margin-bottom: 12px;">${state.total ?? state.packages.length} packages · ${state.active ?? 0} active · ${state.disabled ?? 0} disabled. New installs stay disabled until you enable them.</p>
  ${notice}
  <div data-packages-body>${packagesBody(state, env)}</div>
  ${choice}`
}

async function ensurePackages(env) {
  if (!env || env.kind !== 'local' || !env.running) return
  const state = packagesByEnv.get(env.id)
  if (state?.status === 'loading' || state?.status === 'ready') return
  packagesByEnv.set(env.id, { ...(state || {}), status: 'loading' })
  const result = await window.dashboard.listPackages(env.id).catch((error) => ({ ok: false, error: error.message }))
  if (selected !== env.id) {
    // Switched away mid-load: drop the stale loading state so the next
    // visit refetches instead of staying stuck on "Loading packages…".
    packagesByEnv.delete(env.id)
    return
  }
  if (!result?.ok) {
    packagesByEnv.set(env.id, { ...(packagesByEnv.get(env.id) || {}), status: 'error', error: result?.error || 'Could not load the packages.' })
  } else {
    packagesByEnv.set(env.id, { ...(packagesByEnv.get(env.id) || {}), status: 'ready', packages: result.packages || [], total: result.total, active: result.active, disabled: result.disabled })
  }
  render()
}

async function reloadPackages(env, notice) {
  // Keep the search query and the page across reloads (e.g. after enabling
  // a package), so the list does not jump back to page 1.
  const previous = packagesByEnv.get(env.id) || {}
  packagesByEnv.delete(env.id)
  packagesByEnv.set(env.id, {
    status: 'idle',
    ...(notice ? { notice } : {}),
    query: previous.query || '',
    page: previous.page || 1,
  })
  await ensurePackages(env)
  render()
}

async function handleInstallResult(env, result) {
  if (result?.needsChoice && result.job) {
    const state = packagesByEnv.get(env.id) || {}
    packagesByEnv.set(env.id, { ...state, status: 'ready', job: result.job })
    render()
    return
  }
  if (result?.ok) {
    await reloadPackages(env, { kind: 'ok', text: result.message || 'Package installed.' })
    return
  }
  const state = packagesByEnv.get(env.id) || {}
  packagesByEnv.set(env.id, { ...state, job: null, notice: { kind: 'error', text: result?.error || 'Could not install the package.' } })
  render()
}

function renderDetail() {
  createPanel.hidden = selected !== 'create'
  if (selected === 'create') {
    detailEl.innerHTML = ''
    return
  }
  const env = environments.find((item) => item.id === selected)
  if (!env) {
    detailEl.innerHTML = environments.length
      ? ''
      : '<p class="empty">No environments yet. Create the first one — quick create only asks for a name.</p>'
    return
  }
  detailEl.innerHTML = env.kind === 'cloud' ? cloudDetail(env) : localDetail(env)
  if (env.kind === 'local') void ensurePackages(env)
}

function render() {
  renderSidebar()
  renderDetail()
}

async function refresh() {
  const data = await window.dashboard.listProfiles()
  if (!data || !Array.isArray(data.environments)) {
    detailEl.innerHTML = '<p class="empty">Could not load the environments.</p>'
    return
  }
  environments = data.environments
  cloudOption.hidden = data.cloudEnabled !== true
  if (selected !== 'create' && !environments.some((item) => item.id === selected)) {
    selected = environments[0]?.id ?? 'cloud'
  }
  render()
  // Primary user email confirmed with the runtime, when it is running.
  const current = environments.find((item) => item.id === selected)
  if (current?.kind === 'local' && current?.running) {
    try {
      const live = await window.dashboard.getPrimaryUser(current.id)
      if (live?.email && live.email !== current.adminEmail) {
        const line = detailEl.querySelector('[data-admin-line]')
        if (line) line.innerHTML = `<code>${esc(live.username || current.adminUsername)}</code> · ${esc(live.email)}<span class="row-actions"><button type="button" data-action="reset">${icon('lock')} Reset password</button></span>`
      }
    } catch {}
  }
}

async function refreshBlueprints() {
  try {
    blueprints = await window.dashboard.listBlueprints() || []
  } catch {
    blueprints = []
  }
  const select = document.getElementById('profile-base')
  const current = select.value
  select.innerHTML = '<option value="default">default — the full ThinkIac profile</option>'
    + blueprints.map((item) => `<option value="blueprint:${esc(item.id)}">${esc(item.name)} — blueprint (${esc(item.base)})</option>`).join('')
  if ([...select.options].some((option) => option.value === current)) select.value = current
}

function setFieldError(fieldId, message) {
  const field = document.getElementById(fieldId)
  if (!field) return
  field.classList.toggle('invalid', !!message)
  const errorEl = field.querySelector('.error')
  if (errorEl) errorEl.textContent = message || ''
}

function showCreate() {
  selected = 'create'
  quickResult.hidden = true
  createError.classList.remove('show')
  createError.textContent = ''
  cloudToggle.checked = false
  toggleCloudFields()
  render()
  refreshBlueprints()
  document.getElementById('profile-name').focus()
}

function hideCreate() {
  selected = environments[0]?.id ?? 'cloud'
  render()
}

function toggleAdminFields() {
  const manual = manualAdminCheckbox.checked
  adminFields.hidden = !manual
  quickHint.hidden = manual
}

function toggleCloudFields() {
  const isCloud = cloudToggle.checked
  cloudFields.hidden = !isCloud
  localFields.hidden = isCloud
}

showCreateButton.addEventListener('click', showCreate)
createCancel.addEventListener('click', hideCreate)
manualAdminCheckbox.addEventListener('change', toggleAdminFields)
cloudToggle.addEventListener('change', toggleCloudFields)
importButton.addEventListener('click', async () => {
  importButton.disabled = true
  try {
    const result = await window.dashboard.importProfile()
    if (result?.canceled) return
    if (!result?.ok) {
      alert(result?.error || 'Could not import the environment.')
      return
    }
    await refresh()
    if (result.profile?.id) {
      selected = result.profile.id
      render()
    }
  } finally {
    importButton.disabled = false
  }
})
window.dashboard.onShowCreate(() => showCreate())
// App self-update footer: driven by the state pushed from the main
// process (and a one-time fetch at startup). This is the app's own update,
// distinct from "Update runtime" in the environment detail. Portable builds
// do not self-update yet, so the footer currently shows only the version.
let appUpdateState = { status: 'unavailable', currentVersion: '', latestVersion: null, percent: 0, error: 'Portable builds do not self-update yet — download new versions from the releases page.' }

function renderAppUpdate() {
  const state = appUpdateState
  const version = state.currentVersion ? `App v${state.currentVersion}` : 'App'
  let line = ''
  let actions = ''
  if (state.status === 'checking') {
    line = 'Checking for updates…'
  } else if (state.status === 'up-to-date') {
    line = 'App is up to date.'
    actions = '<button type="button" data-app-update="check">Check for updates</button>'
  } else if (state.status === 'available') {
    line = `Update available: v${state.latestVersion || ''}`
    actions = '<button type="button" class="primary" data-app-update="download">Download</button>'
  } else if (state.status === 'downloading') {
    line = `Downloading… ${state.percent}%`
    actions = `<div class="app-update-bar"><div class="app-update-fill" style="width: ${state.percent}%"></div></div>`
  } else if (state.status === 'downloaded') {
    line = `Update ready: v${state.latestVersion || ''}`
    actions = '<button type="button" class="primary" data-app-update="restart">Update and restart</button>'
  } else if (state.status === 'error') {
    line = state.error || 'Update check failed.'
    actions = '<button type="button" data-app-update="check">Try again</button>'
  } else if (state.status === 'unavailable') {
    line = state.error || 'Self-update is only available in the installed app.'
  } else {
    // No update controls for portable builds: self-update is deferred.
    line = state.error || 'Portable builds do not self-update yet.'
  }
  appUpdateEl.innerHTML = `<div class="app-update-top"><span class="app-update-version">${version}</span><span class="app-update-state">${line}</span></div>${actions ? `<div class="app-update-actions">${actions}</div>` : ''}`
}

async function refreshAppUpdate() {
  try {
    const result = await window.dashboard.getAppUpdateStatus()
    if (result?.ok) {
      appUpdateState = result
      renderAppUpdate()
    }
  } catch {}
}

appUpdateEl.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-app-update]')
  if (!button || button.disabled) return
  button.disabled = true
  try {
    const action = button.dataset.appUpdate
    const result = action === 'check'
      ? await window.dashboard.checkAppUpdate()
      : action === 'download'
        ? await window.dashboard.downloadAppUpdate()
        : await window.dashboard.restartToUpdate()
    if (result?.ok) {
      appUpdateState = result
      renderAppUpdate()
    }
  } catch {}
  button.disabled = false
})

renderAppUpdate()
void refreshAppUpdate()
window.dashboard.onAppUpdate((state) => {
  appUpdateState = state
  renderAppUpdate()
})

window.dashboard.onProfilesChanged(() => { refresh() })

document.querySelector('.sidebar').addEventListener('click', (event) => {
  const item = event.target.closest('[data-select]')
  if (!item) return
  selected = item.dataset.select
  resetOpen = false
  quickResult.hidden = true
  render()
})

document.getElementById('quick-copy').addEventListener('click', (event) => {
  copyText(document.getElementById('quick-password').textContent, event.target)
})
document.getElementById('quick-dismiss').addEventListener('click', () => {
  quickResult.hidden = true
  document.getElementById('quick-password').textContent = ''
})
document.getElementById('quick-open').addEventListener('click', async () => {
  quickResult.hidden = true
  if (lastCreatedProfileId) {
    try { await window.dashboard.openProfile(lastCreatedProfileId) } catch {}
  }
})

createSubmit.addEventListener('click', async () => {
  createSubmit.disabled = true
  try {
    setFieldError('field-name', '')
    setFieldError('field-username', '')
    setFieldError('field-email', '')
    setFieldError('field-password', '')
    setFieldError('field-url', '')
    createError.classList.remove('show')
    const name = document.getElementById('profile-name').value
    if (!cloudOption.hidden && cloudToggle.checked) {
      const result = await window.dashboard.createCloudEnvironment({
        name,
        url: document.getElementById('cloud-url').value,
      })
      if (!result?.ok) {
        if (result?.field === 'name') setFieldError('field-name', result.error)
        else if (result?.field === 'url') setFieldError('field-url', result.error)
        else {
          createError.textContent = result?.error || 'Could not create the environment.'
          createError.classList.add('show')
        }
        return
      }
      document.getElementById('profile-name').value = ''
      await refresh()
      if (result.profile?.id) {
        selected = result.profile.id
        render()
      }
      return
    }
    const quick = !manualAdminCheckbox.checked
    const data = {
      name,
      base: document.getElementById('profile-base').value,
      quick,
    }
    if (!quick) {
      data.admin = {
        username: document.getElementById('admin-username').value,
        email: document.getElementById('admin-email').value,
        password: document.getElementById('admin-password').value,
      }
    }
    const result = await window.dashboard.createProfile(data)
    if (!result?.ok) {
      if (result?.field === 'name') setFieldError('field-name', result.error)
      else if (result?.field === 'username') setFieldError('field-username', result.error)
      else if (result?.field === 'email') setFieldError('field-email', result.error)
      else if (result?.field === 'password') setFieldError('field-password', result.error)
      else {
        createError.textContent = result?.error || 'Could not create the environment.'
        createError.classList.add('show')
      }
      return
    }
    document.getElementById('profile-name').value = ''
    document.getElementById('admin-username').value = ''
    document.getElementById('admin-email').value = ''
    document.getElementById('admin-password').value = ''
    await refresh()
    if (result.profile?.id) {
      selected = result.profile.id
      lastCreatedProfileId = result.profile.id
      render()
      if (result.quick) {
        document.getElementById('quick-username').textContent = result.adminUsername || ''
        document.getElementById('quick-email').textContent = result.adminEmail || ''
        document.getElementById('quick-password').textContent = result.password || ''
        quickResult.hidden = false
      }
    }
  } finally {
    createSubmit.disabled = false
  }
})


// A failed package icon falls back to the package initial, like pkgmgr's
// list view: the image is removed and the initial underneath shows.
detailEl.addEventListener('error', (event) => {
  const img = event.target
  if (!img.matches || !img.matches('img[data-package-icon]')) return
  failedPackageIcons.add(`${img.dataset.packageEnv || ''}:${img.dataset.packageIcon || ''}`)
  img.remove()
}, true)

detailEl.addEventListener('input', (event) => {
  if (!event.target.matches('[data-packages-search]')) return
  const env = environments.find((item) => item.id === selected)
  const state = packagesByEnv.get(env?.id)
  if (!env || !state || state.status !== 'ready') return
  state.query = event.target.value
  state.page = 1
  // Update only the list + pager, so the search field keeps focus.
  const body = detailEl.querySelector('[data-packages-body]')
  if (!body) return
  body.innerHTML = packagesBody(state, env)
})

// Close the "more actions" menu when clicking anywhere else, or with Escape.
document.addEventListener('click', (event) => {
  if (!moreMenuOpen) return
  if (event.target.closest('.menu-wrap')) return
  moreMenuOpen = false
  render()
})
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && moreMenuOpen) {
    moreMenuOpen = false
    render()
  }
})

detailEl.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-action]')
  if (!button) return
  const action = button.dataset.action
  if (action === 'open-cloud') {
    button.disabled = true
    try { await window.dashboard.openCloud() } finally { button.disabled = false }
    return
  }
  if (action === 'open-cloud-environment') {
    const env = environments.find((item) => item.id === selected)
    if (!env) return
    button.disabled = true
    try {
      const result = await window.dashboard.openCloudEnvironment(env.id)
      if (!result?.ok) alert(result?.error || 'Could not open the environment.')
    } finally { button.disabled = false }
    return
  }
  if (action === 'copy-url') {
    copyText(button.dataset.value, button)
    return
  }
  if (action === 'dismiss-start-error') {
    dismissedStartErrors.add(selected)
    render()
    return
  }
  if (action === 'toggle-more') {
    moreMenuOpen = !moreMenuOpen
    render()
    return
  }
  const env = environments.find((item) => item.id === selected)
  if (!env) return
  const id = env.id
  if (action === 'open') {
    if (env.starting) return
    button.disabled = true
    try { await window.dashboard.openProfile(id) } finally { button.disabled = false }
    return
  }
  if (action === 'stop') {
    button.disabled = true
    try {
      await window.dashboard.stopProfile(id)
      await refresh()
    } finally { button.disabled = false }
    return
  }
  if (action === 'restart') {
    button.disabled = true
    try { await window.dashboard.restartProfile(id) } finally { button.disabled = false }
    return
  }
  if (action === 'open-log' || action === 'open-folder' || action === 'open-browser') {
    button.disabled = true
    try {
      const result = action === 'open-log'
        ? await window.dashboard.openLog(id)
        : action === 'open-folder'
          ? await window.dashboard.openProfileFolder(id)
          : await window.dashboard.openInBrowser(id)
      if (!result?.ok) alert(result?.error || 'Could not complete this action.')
    } finally { button.disabled = false }
    return
  }
  if (action === 'save-blueprint') {
    moreMenuOpen = false
    button.disabled = true
    try {
      const result = await window.dashboard.saveBlueprint(id, `${env.name} blueprint`)
      alert(result?.ok ? `Blueprint "${result.blueprint.name}" saved. It now appears as a base when creating an environment.` : (result?.error || 'Could not save the blueprint.'))
    } finally { button.disabled = false }
    return
  }
  if (action === 'clone') {
    moreMenuOpen = false
    button.disabled = true
    try {
      const result = await window.dashboard.cloneProfile(id)
      if (!result?.ok) {
        alert(result?.error || 'Could not clone the environment.')
        return
      }
      await refresh()
      if (result.profile?.id) {
        selected = result.profile.id
        render()
      }
    } finally { button.disabled = false }
    return
  }
  if (action === 'export') {
    moreMenuOpen = false
    button.disabled = true
    try {
      const result = await window.dashboard.exportProfile(id)
      if (result?.canceled) return
      alert(result?.ok ? `Environment exported to:\n${result.path}` : (result?.error || 'Could not export the environment.'))
    } finally { button.disabled = false }
    return
  }
  if (action === 'check-update' || action === 'update-runtime') {
    const updateResult = detailEl.querySelector('[data-update-result]')
    button.disabled = true
    try {
      if (action === 'check-update') {
        const result = await window.dashboard.checkRuntimeUpdate(id)
        updateResult.hidden = false
        if (!result?.ok) {
          updateResult.className = 'result error'
          updateResult.textContent = result?.error || 'Could not check for updates.'
        } else if (result.updateAvailable) {
          updateResult.className = 'result'
          updateResult.textContent = `Update available: installed ${result.installed ?? 'none'}, latest ${result.latest}. Stop the environment and use "Update runtime".`
        } else {
          updateResult.className = 'result ok'
          updateResult.textContent = `The runtime is up to date (${result.installed}).`
        }
      } else {
        updateResult.hidden = false
        updateResult.className = 'result'
        updateResult.textContent = 'Updating the runtime… this can take a few minutes.'
        const result = await window.dashboard.updateRuntime(id)
        if (!result?.ok) {
          updateResult.className = 'result error'
          updateResult.textContent = result?.error || 'Could not update the runtime.'
        } else {
          updateResult.className = 'result ok'
          updateResult.textContent = `Runtime updated to ${result.version}. Start the environment to use it.`
          await refresh()
        }
      }
    } finally { button.disabled = false }
    return
  }
  if (action === 'packages-prev-page' || action === 'packages-next-page') {
    const state = packagesByEnv.get(id)
    if (!state || state.status !== 'ready') return
    const visible = filterPackages(state.packages || [], state.query || '')
    const page = paginatePackages(visible, state.page || 1)
    state.page = action === 'packages-prev-page'
      ? Math.max(1, page.page - 1)
      : Math.min(page.pageCount, page.page + 1)
    render()
    return
  }
  if (action === 'packages-refresh') {
    packagesByEnv.delete(id)
    render()
    void ensurePackages(env)
    return
  }
  if (action === 'packages-enable' || action === 'packages-disable') {
    button.disabled = true
    try {
      const result = action === 'packages-enable'
        ? await window.dashboard.enablePackage(id, button.dataset.name, button.dataset.version || undefined)
        : await window.dashboard.disablePackage(id, button.dataset.name)
      await reloadPackages(env, result?.ok
        ? { kind: 'ok', text: result.message || 'Done.' }
        : { kind: 'error', text: result?.error || 'Could not complete this action.' })
    } finally { button.disabled = false }
    return
  }
  if (action === 'packages-remove') {
    if (!button.classList.contains('armed')) {
      button.classList.add('armed')
      button.textContent = 'Confirm remove?'
      setTimeout(() => { render() }, 4000)
      return
    }
    button.disabled = true
    try {
      const result = await window.dashboard.removePackage(id, button.dataset.name)
      await reloadPackages(env, result?.ok
        ? { kind: 'ok', text: result.message || 'Removed.' }
        : { kind: 'error', text: result?.error || 'Could not remove the package.' })
    } finally { button.disabled = false }
    return
  }
  if (action === 'packages-install-zip') {
    button.disabled = true
    try {
      const result = await window.dashboard.installPackageZip(id)
      if (result?.canceled) return
      await handleInstallResult(env, result)
    } finally { button.disabled = false }
    return
  }
  if (action === 'packages-install-github') {
    const repo = detailEl.querySelector('[data-github-repo]')?.value || ''
    button.disabled = true
    try {
      const result = await window.dashboard.installPackageGitHub(id, repo)
      await handleInstallResult(env, result)
    } finally { button.disabled = false }
    return
  }
  if (action === 'packages-choice') {
    button.disabled = true
    try {
      const result = await window.dashboard.installPackageChoice(id, button.dataset.job, button.dataset.choice)
      await handleInstallResult(env, result)
    } finally { button.disabled = false }
    return
  }
  if (action === 'delete') {
    if (!button.classList.contains('armed')) {
      button.classList.add('armed')
      button.textContent = 'Confirm delete?'
      setTimeout(() => {
        button.classList.remove('armed')
        button.innerHTML = icon('trash')
      }, 4000)
      return
    }
    button.disabled = true
    try {
      const result = await window.dashboard.deleteProfile(id)
      if (!result?.ok) alert(result?.error || 'Could not delete the environment.')
      selected = 'cloud'
      await refresh()
    } finally { button.disabled = false }
    return
  }
  const resetForm = detailEl.querySelector('[data-reset-form]')
  const resetResult = detailEl.querySelector('[data-reset-result]')
  if (action === 'reset') {
    resetOpen = !resetOpen
    if (resetForm) resetForm.hidden = !resetOpen
    if (resetResult) {
      resetResult.hidden = true
      resetResult.textContent = ''
    }
    return
  }
  if (action === 'reset-cancel') {
    resetOpen = false
    if (resetForm) resetForm.hidden = true
    return
  }
  if (action === 'reset-submit') {
    const password = detailEl.querySelector('[data-reset-password]').value
    const confirm = detailEl.querySelector('[data-reset-password-confirm]').value
    resetResult.hidden = false
    if (password.length < 12) {
      resetResult.className = 'result error'
      resetResult.textContent = 'The password must be at least 12 characters.'
      return
    }
    if (password !== confirm) {
      resetResult.className = 'result error'
      resetResult.textContent = 'The passwords do not match.'
      return
    }
    button.disabled = true
    try {
      const result = await window.dashboard.resetPassword(id, password)
      if (result?.ok) {
        resetResult.className = 'result ok'
        resetResult.textContent = result.message || 'Password reset. The user sessions were invalidated.'
        detailEl.querySelector('[data-reset-password]').value = ''
        detailEl.querySelector('[data-reset-password-confirm]').value = ''
      } else {
        resetResult.className = 'result error'
        resetResult.textContent = result?.error || 'Could not reset the password.'
        if (result?.followUp) {
          const follow = document.createElement('div')
          follow.textContent = result.followUp
          resetResult.appendChild(follow)
        }
      }
    } finally {
      button.disabled = false }
  }
})

toggleAdminFields()
toggleCloudFields()
refresh()
