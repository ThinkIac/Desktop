// Renderer da splash: mostra o progresso do boot local e oferece Cancelar
// quando o prazo flexível estoura (o main envia 'runtime-show-cancel').
const status = document.getElementById('status')
const cancelButton = document.getElementById('cancel')

window.runtime.onStatus((message) => { status.textContent = message })
window.runtime.onShowCancel(() => { cancelButton.hidden = false })
cancelButton.addEventListener('click', () => {
  cancelButton.disabled = true
  status.textContent = 'Cancelando…'
  window.runtime.cancel()
})
