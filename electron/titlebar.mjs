// Renderer da faixa de título: controlos fora do conteúdo da página.
// O botão de perfil/modo mostra SÓ o ícone do modo atual (sem texto, para
// a barra não mudar de largura); o tooltip diz para onde muda. O clique
// abre o menu de perfis no processo principal.
const targetLabel = document.getElementById('target-label')
const modeButton = document.getElementById('mode')
const modeIcon = document.getElementById('mode-icon')
const pinButton = document.getElementById('pin')
const maxButton = document.getElementById('max')
const maxIcon = document.getElementById('max-icon')

const ICONS = {
  cloud: '<path d="M7 18h11a4 4 0 0 0 .5-8A6 6 0 0 0 7 10a4 4 0 0 0 0 8Z"/>',
  local: '<rect x="3" y="4" width="18" height="13" rx="2"/><path d="M8 21h8m-4-4v4"/>',
}
const MAXIMIZE_ICON = '<rect x="0.75" y="0.75" width="8.5" height="8.5" rx="1.5" stroke="currentColor" stroke-width="1.2"/>'
const RESTORE_ICON = '<rect x="1" y="3" width="6.5" height="6.5" rx="1" stroke="currentColor" stroke-width="1.2"/><path d="M3 3V2a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H8" fill="none" stroke="currentColor" stroke-width="1.2"/>'

let hiding = false

// Se a ponte não existir (preload não carregou), falha de forma visível em
// vez de morrer em silêncio e deixar os botões da faixa mortos.
if (typeof window.titlebar === 'undefined') {
  targetLabel.textContent = 'Erro na faixa de título'
  throw new Error('window.titlebar em falta: o preload não carregou.')
}

function renderState(state) {
  if (!state) return
  targetLabel.textContent = state.label || (state.icon === 'cloud' ? 'Cloud' : 'Local')
  modeIcon.innerHTML = ICONS[state.icon] || ICONS.cloud
  modeButton.title = state.icon === 'cloud'
    ? `Estás no Cloud — ${state.label || 'Cloud'} (clica para mudar de perfil)`
    : `Estás no perfil ${state.label || 'local'} (clica para mudar de perfil)`
  maxIcon.innerHTML = state.maximized ? RESTORE_ICON : MAXIMIZE_ICON
  maxButton.title = state.maximized ? 'Restaurar' : 'Maximizar'
  pinButton.classList.toggle('pinned', !!state.pinned)
  pinButton.title = state.pinned ? 'Desafixar' : 'Fixar no topo'
}

window.titlebar.onState((state) => renderState(state))
window.titlebar.getState().then(renderState).catch(() => {})

// O main pede o fade-out antes de colapsar a faixa (fullscreen ou janela
// estreita): some aqui e o hub aparece lá dentro, com fade.
window.titlebar.onShow(() => {
  hiding = false
  document.body.classList.remove('fading-out')
})
window.titlebar.onHide(() => {
  if (hiding) return
  hiding = true
  document.body.classList.add('fading-out')
  setTimeout(() => { window.titlebar.hideDone() }, 200)
})

modeButton.addEventListener('click', () => { window.titlebar.openMenu() })
pinButton.addEventListener('click', async () => {
  try { renderState({ ...(await window.titlebar.getState()), pinned: await window.titlebar.togglePin() }) } catch {}
})
document.getElementById('min').addEventListener('click', () => { window.titlebar.minimize() })
maxButton.addEventListener('click', async () => {
  try {
    const maximized = await window.titlebar.maximize()
    renderState({ ...(await window.titlebar.getState()), maximized })
  } catch {}
})
document.getElementById('close').addEventListener('click', () => { window.titlebar.close() })
