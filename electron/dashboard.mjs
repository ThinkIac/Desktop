// Renderer do dashboard: lista Cloud (fixa) + perfis locais, criação de
// perfil com admin, detalhe do utilizador primário e redefinição de senha.
const profilesEl = document.getElementById('profiles')
const createPanel = document.getElementById('create-panel')
const createError = document.getElementById('create-error')
const showCreateButton = document.getElementById('show-create')
const createSubmit = document.getElementById('create-submit')
const createCancel = document.getElementById('create-cancel')

// Se a ponte não existir (preload não carregou), falha de forma visível em
// vez de morrer em silêncio a meio do script e deixar os botões mortos.
if (typeof window.dashboard === 'undefined') {
  profilesEl.innerHTML = '<p class="empty">Não foi possível ligar ao processo principal (ponte do dashboard em falta). Fecha e volta a abrir o ThinkIac.</p>'
  throw new Error('window.dashboard em falta: o preload não carregou.')
}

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

function profileCard(profile) {
  return `
  <div class="card" data-profile-id="${esc(profile.id)}">
    <div class="row">
      <div class="grow">
        <div class="name">${esc(profile.name)}</div>
        <div class="meta">base <code>${esc(profile.base)}</code> · ${esc(formatLastUsed(profile.lastUsedAt))}</div>
        <div class="meta">admin: <code>${esc(profile.adminUsername)}</code> · ${esc(profile.adminEmail)}</div>
      </div>
      <span class="badge ${profile.running ? 'running' : ''}">${profile.running ? 'A correr' : 'Parado'}</span>
      <div class="actions">
        <button type="button" class="primary" data-action="open">Abrir</button>
        <button type="button" data-action="reset">Redefinir senha</button>
        <button type="button" class="danger" data-action="delete">Apagar</button>
      </div>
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
      <div class="actions">
        <button type="button" class="primary" data-action="reset-submit">Guardar nova senha</button>
        <button type="button" data-action="reset-cancel">Cancelar</button>
      </div>
      <p class="result" data-reset-result hidden></p>
    </div>
  </div>`
}

async function refresh() {
  const data = await window.dashboard.listProfiles()
  if (!data || !Array.isArray(data.profiles)) {
    profilesEl.innerHTML = '<p class="empty">Não foi possível carregar os perfis.</p>'
    return
  }
  profilesEl.innerHTML = data.profiles.length
    ? data.profiles.map(profileCard).join('')
    : '<p class="empty">Ainda não há perfis locais. Cria o primeiro — defines o administrador logo na criação.</p>'
  // E-mail do utilizador primário confirmado com o runtime, quando está a correr.
  for (const profile of data.profiles) {
    if (!profile.running) continue
    try {
      const live = await window.dashboard.getPrimaryUser(profile.id)
      if (live?.email && live.email !== profile.adminEmail) {
        const card = profilesEl.querySelector(`[data-profile-id="${profile.id}"] .meta`)
        if (card) card.innerHTML = `admin: <code>${esc(live.username || profile.adminUsername)}</code> · ${esc(live.email)}`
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
  createPanel.hidden = false
  createError.classList.remove('show')
  createError.textContent = ''
  document.getElementById('profile-name').focus()
}

function hideCreate() {
  createPanel.hidden = true
}

showCreateButton.addEventListener('click', showCreate)
createCancel.addEventListener('click', hideCreate)
window.dashboard.onShowCreate(() => showCreate())
window.dashboard.onProfilesChanged(() => { refresh() })
document.getElementById('open-cloud').addEventListener('click', () => { window.dashboard.openCloud() })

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
    hideCreate()
    document.getElementById('profile-name').value = ''
    document.getElementById('admin-username').value = ''
    document.getElementById('admin-email').value = ''
    document.getElementById('admin-password').value = ''
    await refresh()
  } finally {
    createSubmit.disabled = false
  }
})

profilesEl.addEventListener('click', async (event) => {
  const button = event.target.closest('[data-action]')
  if (!button) return
  const card = event.target.closest('[data-profile-id]')
  if (!card) return
  const id = card.dataset.profileId
  const action = button.dataset.action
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
      await refresh()
    } finally { button.disabled = false }
    return
  }
  const resetForm = card.querySelector('[data-reset-form]')
  const resetResult = card.querySelector('[data-reset-result]')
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
    const password = card.querySelector('[data-reset-password]').value
    const confirm = card.querySelector('[data-reset-password-confirm]').value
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
        card.querySelector('[data-reset-password]').value = ''
        card.querySelector('[data-reset-password-confirm]').value = ''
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
