// Renderer do dashboard, estilo LocalWP refinado: barra lateral escura com
// a lista (Cloud fixa + perfis locais) e conteúdo claro com o detalhe do
// item selecionado. A criação de perfil define o admin logo ali.
const cloudListEl = document.getElementById('cloud-list')
const profileListEl = document.getElementById('profile-list')
const detailEl = document.getElementById('detail')
const createPanel = document.getElementById('create-panel')
const createError = document.getElementById('create-error')
const showCreateButton = document.getElementById('show-create')
const createSubmit = document.getElementById('create-submit')
const createCancel = document.getElementById('create-cancel')

// Se a ponte não existir (preload não carregou), falha de forma visível em
// vez de morrer em silêncio a meio do script e deixar os botões mortos.
if (typeof window.dashboard === 'undefined') {
  detailEl.innerHTML = '<p class="empty">Não foi possível ligar ao processo principal (ponte do dashboard em falta). Fecha e volta a abrir o ThinkIac.</p>'
  throw new Error('window.dashboard em falta: o preload não carregou.')
}

let profiles = []
let selected = 'cloud' // 'cloud' | profile id | 'create'

const esc = (value) => String(value ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;')

function formatLastUsed(iso) {
  if (!iso) return 'nunca usado'
  try {
    return `última utilização ${new Date(iso).toLocaleString('pt-BR')}`
  } catch {
    return ''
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
      meta: `base ${profile.base} · ${profile.running ? 'a correr' : 'parado'}`,
      dot: profile.running ? 'running' : '',
      selected: selected === profile.id,
    })).join('')
    : '<p style="padding: 4px 18px; font-size: 12px; color: var(--side-muted);">Ainda não há perfis locais.</p>'
}

function cloudDetail() {
  return `
  <p class="eyebrow">Cloud — fixa</p>
  <h1>Cloud <span class="status fixed"><span class="dot"></span>Sempre disponível</span></h1>
  <p class="subtitle">Os teus agentes na nuvem, em thinkiac.cloud.</p>
  <div class="actions">
    <button type="button" class="primary" data-action="open-cloud">Abrir Cloud</button>
  </div>
  <div class="info">
    <div class="info-row"><span class="label">Endereço</span><span class="value"><code>thinkiac.cloud</code></span></div>
    <div class="info-row"><span class="label">Conta</span><span class="value">A tua conta Cloud — o login é feito no navegador.</span></div>
  </div>`
}

function profileDetail(profile) {
  return `
  <p class="eyebrow">Perfil local</p>
  <h1>${esc(profile.name)} <span class="status${profile.running ? ' running' : ''}"><span class="dot"></span>${profile.running ? 'A correr' : 'Parado'}</span></h1>
  <p class="subtitle">base <code>${esc(profile.base)}</code> · ${esc(formatLastUsed(profile.lastUsedAt))}</p>
  <div class="actions">
    <button type="button" class="primary" data-action="open">Abrir</button>
    <button type="button" data-action="reset">Redefinir senha</button>
    <button type="button" class="danger" data-action="delete">Apagar</button>
  </div>
  <div class="info">
    <div class="info-row"><span class="label">Base</span><span class="value"><code>${esc(profile.base)}</code></span></div>
    <div class="info-row"><span class="label">Administrador</span><span class="value" data-admin-line><code>${esc(profile.adminUsername)}</code> · ${esc(profile.adminEmail)}</span></div>
    <div class="info-row"><span class="label">Última utilização</span><span class="value">${esc(formatLastUsed(profile.lastUsedAt))}</span></div>
    <div class="info-row"><span class="label">Estado</span><span class="value">${profile.running ? 'A correr' : 'Parado'}</span></div>
  </div>
  <div class="reset-form" data-reset-form hidden>
    <p class="note">A nova senha tem de ter pelo menos 12 caracteres. A troca invalida as sessões do utilizador.</p>
    <div class="field">
      <label>Nova senha</label>
      <input type="password" data-reset-password autocomplete="new-password" placeholder="Nova senha do admin">
    </div>
    <div class="field">
      <label>Confirmar nova senha</label>
      <input type="password" data-reset-password-confirm autocomplete="new-password" placeholder="Repete a nova senha">
    </div>
    <div class="actions" style="margin-bottom:0;">
      <button type="button" class="primary" data-action="reset-submit">Guardar nova senha</button>
      <button type="button" data-action="reset-cancel">Cancelar</button>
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
      : '<p class="empty">Ainda não há perfis locais. Cria o primeiro — defines o administrador logo na criação.</p>'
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
    detailEl.innerHTML = '<p class="empty">Não foi possível carregar os perfis.</p>'
    return
  }
  profiles = data.profiles
  if (selected !== 'cloud' && selected !== 'create' && !profiles.some((item) => item.id === selected)) {
    selected = profiles[0]?.id ?? 'cloud'
  }
  render()
  // E-mail do utilizador primário confirmado com o runtime, quando está a correr.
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

function setFieldError(fieldId, message) {
  const field = document.getElementById(fieldId)
  if (!field) return
  field.classList.toggle('invalid', !!message)
  const errorEl = field.querySelector('.error')
  if (errorEl) errorEl.textContent = message || ''
}

function showCreate() {
  selected = 'create'
  createError.classList.remove('show')
  createError.textContent = ''
  render()
  document.getElementById('profile-name').focus()
}

function hideCreate() {
  selected = profiles[0]?.id ?? 'cloud'
  render()
}

showCreateButton.addEventListener('click', showCreate)
createCancel.addEventListener('click', hideCreate)
window.dashboard.onShowCreate(() => showCreate())
window.dashboard.onProfilesChanged(() => { refresh() })

document.querySelector('.sidebar').addEventListener('click', (event) => {
  const item = event.target.closest('[data-select]')
  if (!item) return
  selected = item.dataset.select
  render()
})

createSubmit.addEventListener('click', async () => {
  createSubmit.disabled = true
  try {
    setFieldError('field-name', '')
    setFieldError('field-username', '')
    setFieldError('field-email', '')
    setFieldError('field-password', '')
    createError.classList.remove('show')
    const data = {
      name: document.getElementById('profile-name').value,
      base: document.getElementById('profile-base').value,
      admin: {
        username: document.getElementById('admin-username').value,
        email: document.getElementById('admin-email').value,
        password: document.getElementById('admin-password').value,
      },
    }
    const result = await window.dashboard.createProfile(data)
    if (!result?.ok) {
      if (result?.field === 'name') setFieldError('field-name', result.error)
      else if (result?.field === 'username') setFieldError('field-username', result.error)
      else if (result?.field === 'email') setFieldError('field-email', result.error)
      else if (result?.field === 'password') setFieldError('field-password', result.error)
      else {
        createError.textContent = result?.error || 'Não foi possível criar o perfil.'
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
      render()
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
  const profile = profiles.find((item) => item.id === selected)
  if (!profile) return
  const id = profile.id
  if (action === 'open') {
    button.disabled = true
    try { await window.dashboard.openProfile(id) } finally { button.disabled = false }
    return
  }
  if (action === 'delete') {
    if (!button.classList.contains('armed')) {
      button.classList.add('armed')
      button.textContent = 'Confirmar apagar?'
      setTimeout(() => {
        button.classList.remove('armed')
        button.textContent = 'Apagar'
      }, 4000)
      return
    }
    button.disabled = true
    try {
      const result = await window.dashboard.deleteProfile(id)
      if (!result?.ok) alert(result?.error || 'Não foi possível apagar o perfil.')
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
      resetResult.textContent = 'A senha precisa de pelo menos 12 caracteres.'
      return
    }
    if (password !== confirm) {
      resetResult.className = 'result error'
      resetResult.textContent = 'As senhas não coincidem.'
      return
    }
    button.disabled = true
    try {
      const result = await window.dashboard.resetPassword(id, password)
      if (result?.ok) {
        resetResult.className = 'result ok'
        resetResult.textContent = 'Senha redefinida. As sessões do utilizador foram invalidadas.'
        detailEl.querySelector('[data-reset-password]').value = ''
        detailEl.querySelector('[data-reset-password-confirm]').value = ''
      } else {
        resetResult.className = 'result error'
        resetResult.textContent = result?.error || 'Não foi possível redefinir a senha.'
        if (result?.followUp) {
          const follow = document.createElement('div')
          follow.textContent = result.followUp
          resetResult.appendChild(follow)
        }
      }
    } finally {
      button.disabled = false
    }
  }
})

refresh()
