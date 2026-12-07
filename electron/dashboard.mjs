// Dashboard renderer, LocalWP-style: dark sidebar with the list
// (fixed Cloud + local profiles) and light content with the detail of the
// selected item. Profile creation is one click by default; the admin can
// be set manually instead.
const cloudListEl = document.getElementById('cloud-list')
const profileListEl = document.getElementById('profile-list')
const detailEl = document.getElementById('detail')
const createPanel = document.getElementById('create-panel')
const createError = document.getElementById('create-error')
const showCreateButton = document.getElementById('show-create')
const importButton = document.getElementById('import-profile')
const createSubmit = document.getElementById('create-submit')
const createCancel = document.getElementById('create-cancel')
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

let profiles = []
let blueprints = []
let selected = 'cloud' // 'cloud' | profile id | 'create'
let lastCreatedProfileId = null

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

function sideItem({ key, name, meta, dot, selected: isSelected }) {
  return `
  <button type="button" class="side-item${isSelected ? ' selected' : ''}" data-select="${esc(key)}">
    <span class="dot ${esc(dot)}"></span>
    <span class="item-text">
      <span class="item-name">${esc(name)}</span>
      <span class="item-meta">${esc(meta)}</span>
    </span>
  </button>`
}

function renderSidebar() {
  cloudListEl.innerHTML = sideItem({
    key: 'cloud',
    name: 'Cloud',
    meta: 'thinkiac.cloud',
    dot: 'fixed',
    selected: selected === 'cloud',
  })
  profileListEl.innerHTML = profiles.length
    ? profiles.map((profile) => sideItem({
      key: profile.id,
      name: profile.name,
      meta: `base ${profile.base} · ${profile.running ? 'running' : 'stopped'}`,
      dot: profile.running ? 'running' : '',
      selected: selected === profile.id,
    })).join('')
    : '<p style="padding: 4px 18px; font-size: 12px; color: var(--side-muted);">No local profiles yet.</p>'
}

function cloudDetail() {
  return `
  <p class="eyebrow">Cloud — fixed</p>
  <h1>Cloud <span class="status fixed"><span class="dot"></span>Always available</span></h1>
  <p class="subtitle">Your agents in the cloud, at thinkiac.cloud.</p>
  <div class="actions">
    <button type="button" class="primary" data-action="open-cloud">Open Cloud</button>
  </div>
  <div class="info">
    <div class="info-row"><span class="label">Address</span><span class="value"><code>thinkiac.cloud</code></span></div>
    <div class="info-row"><span class="label">Account</span><span class="value">Your Cloud account — sign in happens in the browser.</span></div>
  </div>`
}

function profileDetail(profile) {
  const running = profile.running
  return `
  <p class="eyebrow">Local profile</p>
  <h1>${esc(profile.name)} <span class="status${running ? ' running' : ''}"><span class="dot"></span>${running ? 'Running' : 'Stopped'}</span></h1>
  <p class="subtitle">base <code>${esc(profile.base)}</code> · ${esc(formatLastUsed(profile.lastUsedAt))}</p>
  <div class="actions">
    <button type="button" class="primary" data-action="open">${running ? 'Open' : 'Start'}</button>
    ${running ? '<button type="button" data-action="stop">Stop</button><button type="button" data-action="restart">Restart</button>' : ''}
    <button type="button" data-action="reset">Reset password</button>
    <button type="button" class="danger" data-action="delete">Delete</button>
  </div>
  <p class="section-title">Overview</p>
  <div class="info">
    <div class="info-row"><span class="label">Local URL</span><span class="value">${profile.localUrl ? `<code>${esc(profile.localUrl)}</code> <button type="button" data-action="copy-url" data-value="${esc(profile.localUrl)}">Copy</button>` : 'Not started yet'}</span></div>
    <div class="info-row"><span class="label">Runtime version</span><span class="value">${profile.runtimeVersion ? `<code>${esc(profile.runtimeVersion)}</code>` : 'Not installed yet'}</span></div>
    <div class="info-row"><span class="label">Packages</span><span class="value">${profile.packageCount == null ? 'Unknown' : esc(profile.packageCount)}</span></div>
    <div class="info-row"><span class="label">Data size</span><span class="value">${esc(formatBytes(profile.diskSizeBytes))}</span></div>
    <div class="info-row"><span class="label">Base</span><span class="value"><code>${esc(profile.base)}</code></span></div>
    <div class="info-row"><span class="label">Admin</span><span class="value" data-admin-line><code>${esc(profile.adminUsername)}</code> · ${esc(profile.adminEmail)}</span></div>
    <div class="info-row"><span class="label">Last used</span><span class="value">${esc(formatLastUsed(profile.lastUsedAt))}</span></div>
    <div class="info-row"><span class="label">Status</span><span class="value">${running ? 'Running' : 'Stopped'}</span></div>
  </div>
  <p class="section-title">Logs</p>
  <div class="actions" style="margin-top:0;">
    <button type="button" data-action="open-log">View logs</button>
    <button type="button" data-action="open-folder">Open profile folder</button>
    ${running ? '<button type="button" data-action="open-browser">Open in browser</button>' : ''}
  </div>
  <p class="section-title">Utilities</p>
  <div class="actions" style="margin-top:0;">
    <button type="button" data-action="save-blueprint">Save as blueprint</button>
    <button type="button" data-action="clone">Clone</button>
    <button type="button" data-action="export">Export…</button>
  </div>
  <p class="section-title">Runtime</p>
  <div class="actions" style="margin-top:0;">
    <button type="button" data-action="check-update">Check for updates</button>
    <button type="button" data-action="update-runtime" ${running ? 'disabled title="Stop the profile first"' : ''}>Update runtime</button>
  </div>
  <p class="result" data-update-result hidden></p>
  <div class="reset-form" data-reset-form hidden>
    <p class="note">The profile must be running. The new password must be at least 12 characters. Changing it invalidates all sessions — you will need to log in again with the new password.</p>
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
  </div>`
}

function renderDetail() {
  createPanel.hidden = selected !== 'create'
  if (selected === 'create') {
    detailEl.innerHTML = ''
    return
  }
  if (selected === 'cloud') {
    detailEl.innerHTML = cloudDetail()
    return
  }
  const profile = profiles.find((item) => item.id === selected)
  if (!profile) {
    detailEl.innerHTML = profiles.length
      ? ''
      : '<p class="empty">No local profiles yet. Create the first one — quick create only asks for a name.</p>'
    return
  }
  detailEl.innerHTML = profileDetail(profile)
}

function render() {
  renderSidebar()
  renderDetail()
}

async function refresh() {
  const data = await window.dashboard.listProfiles()
  if (!data || !Array.isArray(data.profiles)) {
    detailEl.innerHTML = '<p class="empty">Could not load the profiles.</p>'
    return
  }
  profiles = data.profiles
  if (selected !== 'cloud' && selected !== 'create' && !profiles.some((item) => item.id === selected)) {
    selected = profiles[0]?.id ?? 'cloud'
  }
  render()
  // Primary user email confirmed with the runtime, when it is running.
  const current = profiles.find((item) => item.id === selected)
  if (current?.running) {
    try {
      const live = await window.dashboard.getPrimaryUser(current.id)
      if (live?.email && live.email !== current.adminEmail) {
        const line = detailEl.querySelector('[data-admin-line]')
        if (line) line.innerHTML = `<code>${esc(live.username || current.adminUsername)}</code> · ${esc(live.email)}`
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
  render()
  refreshBlueprints()
  document.getElementById('profile-name').focus()
}

function hideCreate() {
  selected = profiles[0]?.id ?? 'cloud'
  render()
}

function toggleAdminFields() {
  const manual = manualAdminCheckbox.checked
  adminFields.hidden = !manual
  quickHint.hidden = manual
}

showCreateButton.addEventListener('click', showCreate)
createCancel.addEventListener('click', hideCreate)
manualAdminCheckbox.addEventListener('change', toggleAdminFields)
importButton.addEventListener('click', async () => {
  importButton.disabled = true
  try {
    const result = await window.dashboard.importProfile()
    if (result?.canceled) return
    if (!result?.ok) {
      alert(result?.error || 'Could not import the profile.')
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
window.dashboard.onProfilesChanged(() => { refresh() })

document.querySelector('.sidebar').addEventListener('click', (event) => {
  const item = event.target.closest('[data-select]')
  if (!item) return
  selected = item.dataset.select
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
    createError.classList.remove('show')
    const quick = !manualAdminCheckbox.checked
    const data = {
      name: document.getElementById('profile-name').value,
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
        createError.textContent = result?.error || 'Could not create the profile.'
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

detailEl.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-action]')
  if (!button) return
  const action = button.dataset.action
  if (action === 'open-cloud') {
    button.disabled = true
    try { await window.dashboard.openCloud() } finally { button.disabled = false }
    return
  }
  if (action === 'copy-url') {
    copyText(button.dataset.value, button)
    return
  }
  const profile = profiles.find((item) => item.id === selected)
  if (!profile) return
  const id = profile.id
  if (action === 'open') {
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
    button.disabled = true
    try {
      const result = await window.dashboard.saveBlueprint(id, `${profile.name} blueprint`)
      alert(result?.ok ? `Blueprint "${result.blueprint.name}" saved. It now appears as a base when creating a profile.` : (result?.error || 'Could not save the blueprint.'))
    } finally { button.disabled = false }
    return
  }
  if (action === 'clone') {
    button.disabled = true
    try {
      const result = await window.dashboard.cloneProfile(id)
      if (!result?.ok) {
        alert(result?.error || 'Could not clone the profile.')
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
    button.disabled = true
    try {
      const result = await window.dashboard.exportProfile(id)
      if (result?.canceled) return
      alert(result?.ok ? `Profile exported to:\n${result.path}` : (result?.error || 'Could not export the profile.'))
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
          updateResult.textContent = `Update available: installed ${result.installed ?? 'none'}, latest ${result.latest}. Stop the profile and use "Update runtime".`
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
          updateResult.textContent = `Runtime updated to ${result.version}. Start the profile to use it.`
          await refresh()
        }
      }
    } finally { button.disabled = false }
    return
  }
  if (action === 'delete') {
    if (!button.classList.contains('armed')) {
      button.classList.add('armed')
      button.textContent = 'Confirm delete?'
      setTimeout(() => {
        button.classList.remove('armed')
        button.textContent = 'Delete'
      }, 4000)
      return
    }
    button.disabled = true
    try {
      const result = await window.dashboard.deleteProfile(id)
      if (!result?.ok) alert(result?.error || 'Could not delete the profile.')
      selected = 'cloud'
      await refresh()
    } finally { button.disabled = false }
    return
  }
  const resetForm = detailEl.querySelector('[data-reset-form]')
  const resetResult = detailEl.querySelector('[data-reset-result]')
  if (action === 'reset') {
    resetForm.hidden = !resetForm.hidden
    resetResult.hidden = true
    resetResult.textContent = ''
    return
  }
  if (action === 'reset-cancel') {
    resetForm.hidden = true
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
refresh()

