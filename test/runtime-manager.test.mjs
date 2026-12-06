import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  COLD_BOOT_TIMEOUT_MS, UNKNOWN_BOOT_TIMEOUT_MS, WARM_BOOT_TIMEOUT_MS,
  RELEASES_URL, latestRuntimeRelease, openRuntimeLog, resolveReadyTimeout,
  validateManifest, waitForReady,
} from '../electron/runtime-manager.mjs'

test('consulta as releases oficiais do Runtime', () => {
  assert.equal(RELEASES_URL, 'https://api.github.com/repos/ThinkIac/ThinkIac/releases')
})

const windowsManifest = {
  schemaVersion: 2,
  runtime: {
    version: '1.0.0', entrypoint: 'index.js', readinessPath: '/__ready',
    platforms: {
      'win32-x64': { asset: 'thinkiac-runtime-win-x64-1.0.0.zip', sha256: 'a'.repeat(64), nodeEntrypoint: 'node/node.exe' },
    },
  },
}

test('aceita apenas um manifesto compatível', () => {
  const runtime = validateManifest(windowsManifest)
  assert.equal(runtime.version, '1.0.0')
  assert.throws(() => validateManifest({ schemaVersion: 1, runtime: { version: '../bad' } }))
})

test('procura uma release Windows depois de uma release de código-fonte', async (t) => {
  const release = (version, archive) => ({
    assets: [
      { name: 'runtime-manifest.json', browser_download_url: `https://example.test/${version}` },
      ...(archive ? [{ name: archive, browser_download_url: 'https://example.test/runtime.zip' }] : []),
    ],
  })
  const archive = windowsManifest.runtime.platforms['win32-x64'].asset
  const responses = new Map([
    [`${RELEASES_URL}?per_page=30&page=1`, [release('source'), release('windows', archive)]],
    ['https://example.test/source', { schemaVersion: 1 }],
    ['https://example.test/windows', windowsManifest],
  ])
  t.mock.method(globalThis, 'fetch', async (url) => Response.json(responses.get(url)))
  const selected = await latestRuntimeRelease(() => {})
  assert.equal(selected.archiveUrl, 'https://example.test/runtime.zip')
})

test('aguarda readiness JSON após um redirect para login', async (t) => {
  let requests = 0
  const server = createServer((req, res) => {
    requests++
    if (requests === 1) {
      res.writeHead(302, { Location: '/login', Connection: 'close' }).end()
    } else {
      assert.equal(req.url, '/__ready')
      res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' }).end('{"ready":true}')
    }
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  t.after(() => server.close())
  await waitForReady({ port: server.address().port, readinessPath: '/__ready', timeoutMs: 2_000 })
  assert.equal(requests, 2)
})

test('reporta erro de execução do Node sem esperar o prazo de readiness', async () => {
  const child = spawn(process.execPath, [], { cwd: 'diretorio-de-runtime-inexistente' })
  await assert.rejects(waitForReady({ port: 1, readinessPath: '/__ready', child }), { code: 'ENOENT' })
})

test('usa timeout adaptativo: 600 s no boot frio, 120 s no quente, 300 s quando desconhecido', () => {
  assert.equal(COLD_BOOT_TIMEOUT_MS, 600_000)
  assert.equal(WARM_BOOT_TIMEOUT_MS, 120_000)
  assert.equal(UNKNOWN_BOOT_TIMEOUT_MS, 300_000)
  assert.equal(resolveReadyTimeout({ coldBoot: true }), 600_000)
  assert.equal(resolveReadyTimeout({ coldBoot: false }), 120_000)
  assert.equal(resolveReadyTimeout({}), 300_000)
  assert.equal(resolveReadyTimeout(), 300_000)
})

test('após o prazo, continua o polling e retorna quando o runtime fica pronto', async (t) => {
  let requests = 0
  const server = createServer((req, res) => {
    requests++
    if (requests < 4) {
      res.writeHead(503, { 'Content-Type': 'application/json', Connection: 'close' }).end('{"ready":false}')
    } else {
      res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' }).end('{"ready":true}')
    }
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  t.after(() => server.close())
  let softTimeouts = 0
  const url = await waitForReady({
    port: server.address().port, readinessPath: '/__ready', timeoutMs: 50,
    onSoftTimeout: () => { softTimeouts++ },
  })
  assert.equal(softTimeouts, 1)
  assert.ok(requests >= 4)
  assert.ok(url.endsWith('/__ready'))
})

test('no timeout, não mata o filho e continua o polling até o cancelamento', async (t) => {
  let requests = 0
  const server = createServer((req, res) => {
    requests++
    res.writeHead(503, { 'Content-Type': 'application/json', Connection: 'close' }).end('{"ready":false}')
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  t.after(() => server.close())
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'])
  t.after(() => child.kill())
  const cancel = new AbortController()
  let softTimeouts = 0
  let requestsAtSoftTimeout = 0
  const promise = waitForReady({
    port: server.address().port, readinessPath: '/__ready', child,
    timeoutMs: 100,
    onSoftTimeout: () => { softTimeouts++; requestsAtSoftTimeout = requests },
    cancelSignal: cancel.signal,
  })
  await delay(600)
  assert.equal(softTimeouts, 1)
  assert.equal(child.exitCode, null)
  assert.equal(child.signalCode, null)
  assert.ok(requests > requestsAtSoftTimeout, `polling parou após o timeout (${requests} <= ${requestsAtSoftTimeout})`)
  cancel.abort(new Error('cancelado pelo usuário'))
  await assert.rejects(promise, /cancelado pelo usuário/)
  assert.equal(child.exitCode, null)
  assert.equal(child.signalCode, null)
})

test('cancelar antes do prazo rejeita sem matar o filho', async (t) => {
  const server = createServer((req, res) => {
    res.writeHead(503, { 'Content-Type': 'application/json', Connection: 'close' }).end('{"ready":false}')
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  t.after(() => server.close())
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60_000)'])
  t.after(() => child.kill())
  const cancel = new AbortController()
  const promise = waitForReady({
    port: server.address().port, readinessPath: '/__ready', child,
    timeoutMs: 60_000, cancelSignal: cancel.signal,
  })
  await delay(100)
  cancel.abort()
  await assert.rejects(promise, { name: 'AbortError' })
  assert.equal(child.exitCode, null)
  assert.equal(child.signalCode, null)
})

test('rotaciona o log do runtime quando passa do limite', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'thinkiac-log-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, 'runtime.log'), 'x'.repeat(100))
  const { path, stream } = await openRuntimeLog(dir, { maxBytes: 10 })
  assert.equal(path, join(dir, 'runtime.log'))
  assert.equal(await readFile(join(dir, 'runtime.log.1'), 'utf8'), 'x'.repeat(100))
  stream.write('novo\n')
  await new Promise((resolve) => stream.end(resolve))
  const content = await readFile(path, 'utf8')
  assert.ok(content.endsWith('novo\n'))
  assert.match(content, /log do Runtime local/)
})

test('anexa ao log do runtime sem rotacionar quando está abaixo do limite', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'thinkiac-log-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, 'runtime.log'), 'antigo\n')
  const { path, stream } = await openRuntimeLog(dir, { maxBytes: 1024 })
  stream.write('novo\n')
  await new Promise((resolve) => stream.end(resolve))
  const content = await readFile(path, 'utf8')
  assert.ok(content.startsWith('antigo\n'))
  assert.ok(content.endsWith('novo\n'))
  await assert.rejects(readFile(join(dir, 'runtime.log.1'), 'utf8'), { code: 'ENOENT' })
})
