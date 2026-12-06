// Renderer da splash: Sigma pequeno e subtil, progresso estruturado
// "Instalando Runtime local (n/5)" + frase rotativa tranquilizadora.
// O main envia objetos { step, total, message } (ou uma string legada).
const stepEl = document.getElementById('step')
const statusEl = document.getElementById('status')
const phraseEl = document.getElementById('phrase')
const cancelButton = document.getElementById('cancel')

// Se a ponte não existir (preload não carregou), falha de forma visível em
// vez de morrer em silêncio e deixar a splash parada sem progresso.
if (typeof window.runtime === 'undefined') {
  statusEl.textContent = 'Não foi possível ligar ao processo principal (ponte da splash em falta).'
  throw new Error('window.runtime em falta: o preload não carregou.')
}

// Frases rotativas durante o setup. Não são progresso real — são contexto
// para o primeiro uso demorar sem parecer parado.
const PHRASES = [
  'O primeiro uso baixa o runtime…',
  'Isto pode levar alguns minutos no primeiro uso.',
  'O runtime local corre só na tua máquina.',
  'Podes cancelar quando quiseres — nada fica a meio.',
  'A seguir, os teus agentes arrancam no perfil escolhido.',
]
const PHRASE_INTERVAL_MS = 4000

let phraseIndex = 0
let phraseTimer = null

function showPhrase() {
  phraseEl.style.opacity = '0'
  setTimeout(() => {
    phraseEl.textContent = PHRASES[phraseIndex % PHRASES.length]
    phraseIndex++
    phraseEl.style.opacity = ''
  }, 400)
}

function startPhrases() {
  if (phraseTimer) return
  showPhrase()
  phraseTimer = setInterval(showPhrase, PHRASE_INTERVAL_MS)
}

function stopPhrases() {
  if (phraseTimer) clearInterval(phraseTimer)
  phraseTimer = null
}

function renderProgress(input) {
  const progress = typeof input === 'string'
    ? { step: null, total: null, message: input }
    : input || {}
  if (progress.step && progress.total) {
    stepEl.textContent = `Instalando Runtime local (${progress.step}/${progress.total})`
  } else {
    stepEl.textContent = ''
  }
  statusEl.textContent = progress.message || ''
}

window.runtime.onStatus((progress) => { renderProgress(progress) })
window.runtime.onShowCancel(() => { cancelButton.hidden = false })
cancelButton.addEventListener('click', () => {
  cancelButton.disabled = true
  stopPhrases()
  statusEl.textContent = 'Cancelando…'
  window.runtime.cancel()
})

startPhrases()
