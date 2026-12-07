import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  BOOT_TOTAL_PHASES, COLD_BOOT_TIMEOUT_MS, UNKNOWN_BOOT_TIMEOUT_MS, WARM_BOOT_TIMEOUT_MS,
  PROFILE_SOURCE_BASE, RELEASES_URL, buildRuntimeEnv, downloadBaseProfileFiles, ensureBaseProfileFiles,
  latestRuntimeRelease, openRuntimeLog, resolveReadyTimeout, validateBaseProfileFiles,
  validateManifest, waitForReady,
} from '../electron/runtime-manager.mjs'

test('the base profile files come from the ThinkIac profile distribution', () => {
  assert.equal(PROFILE_SOURCE_BASE, 'https://raw.githubusercontent.com/ThinkIac/ThinkIac/main/profiles')
})

test('validateBaseProfileFiles accepts a valid manifest/lock pair', () => {
  const manifest = JSON.stringify({ version: 1, name: 'default', dependencies: { auth: 'ThinkIac/auth#main' } })
  const lock = JSON.stringify({ version: 1, dependencies: { auth: { source: 'ThinkIac/auth#main', commit: 'a'.repeat(40) } } })
  assert.deepEqual(validateBaseProfileFiles(manifest, lock).manifest.name, 'default')
  assert.throws(() => validateBaseProfileFiles('not json', lock), /not valid JSON/)
  assert.throws(() => validateBaseProfileFiles(JSON.stringify({ version: 2, dependencies: {} }), lock), /manifest is invalid/)
  assert.throws(() => validateBaseProfileFiles(manifest, JSON.stringify({ version: 1 })), /lock is invalid/)
})

test('downloadBaseProfileFiles fetches both files from the profile distribution', async (t) => {
  const manifest = JSON.stringify({ version: 1, name: 'default', dependencies: {} })
  const lock = JSON.stringify({ version: 1, dependencies: {} })
  const seen = []
  const fetchFn = async (url) => {
    seen.push(url)
    return { ok: true, text: async () => (url.endsWith('default.json') ? manifest : lock) }
  }
  const result = await downloadBaseProfileFiles({ fetchFn })
  assert.equal(result.manifestText, manifest)
  assert.equal(result.lockText, lock)
  assert.deepEqual(seen, [`${PROFILE_SOURCE_BASE}/default.json`, `${PROFILE_SOURCE_BASE}/default.lock.json`])
  await assert.rejects(
    downloadBaseProfileFiles({ fetchFn: async () => ({ ok: false, status: 404 }) }),
    /Could not download the base profile file/,
  )
})

test('ensureBaseProfileFiles copies the bundled pair when the runtime ZIP has none', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'thinkiac-base-profile-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const bundledDir = join(dir, 'bundle')
  await mkdir(join(bundledDir, 'profiles'), { recursive: true })
  const manifest = JSON.stringify({ version: 1, name: 'default', dependencies: { auth: 'ThinkIac/auth#main' } })
  const lock = JSON.stringify({ version: 1, dependencies: { auth: { source: 'ThinkIac/auth#main', commit: 'a'.repeat(40) } } })
  await writeFile(join(bundledDir, 'profiles', 'default.json'), manifest)
  await writeFile(join(bundledDir, 'profiles', 'default.lock.json'), lock)
  const installedDir = join(dir, 'installed')
  const result = await ensureBaseProfileFiles({ directory: installedDir, bundledDir, fetchFn: async () => { throw new Error('must not download') } })
  assert.equal(result.source, 'bundled')
  assert.equal(await readFile(join(installedDir, 'profiles', 'default.json'), 'utf8'), manifest)
  assert.equal(await readFile(join(installedDir, 'profiles', 'default.lock.json'), 'utf8'), lock)
  // A second call reuses the installed pair without touching the bundle.
  const again = await ensureBaseProfileFiles({ directory: installedDir, bundledDir: join(dir, 'missing') })
  assert.equal(again.source, 'installed')
})

test('ensureBaseProfileFiles downloads the pair when nothing is bundled', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'thinkiac-base-profile-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const manifest = JSON.stringify({ version: 1, name: 'default', dependencies: {} })
  const lock = JSON.stringify({ version: 1, dependencies: {} })
  const fetchFn = async (url) => ({ ok: true, text: async () => (url.endsWith('default.json') ? manifest : lock) })
  const result = await ensureBaseProfileFiles({ directory: join(dir, 'installed'), fetchFn })
  assert.equal(result.source, 'downloaded')
  assert.equal(await readFile(join(dir, 'installed', 'profiles', 'default.json'), 'utf8'), manifest)
})

test('ensureBaseProfileFiles fails clearly when the pair is unavailable anywhere', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'thinkiac-base-profile-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await assert.rejects(
    ensureBaseProfileFiles({ directory: join(dir, 'installed'), fetchFn: async () => ({ ok: false, status: 404 }) }),
    /Could not download the base profile file/,
  )
})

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

test('o progresso da release é estruturado: { step, total, message }', async (t) => {
  const responses = new Map([
    [`${RELEASES_URL}?per_page=30&page=1`, [{
      assets: [
        { name: 'runtime-manifest.json', browser_download_url: 'https://example.test/windows' },
        { name: windowsManifest.runtime.platforms['win32-x64'].asset, browser_download_url: 'https://example.test/runtime.zip' },
      ],
    }]],
    ['https://example.test/windows', windowsManifest],
  ])
  t.mock.method(globalThis, 'fetch', async (url) => Response.json(responses.get(url)))
  const seen = []
  await latestRuntimeRelease((progress) => { seen.push(progress) })
  assert.equal(BOOT_TOTAL_PHASES, 5)
  assert.ok(seen.length >= 1)
  for (const progress of seen) {
    assert.equal(typeof progress.step, 'number')
    assert.equal(progress.total, 5)
    assert.equal(typeof progress.message, 'string')
    assert.ok(progress.message.length > 0)
  }
  assert.equal(seen[0].step, 1)
})

test('waitForReady emite a fase 5/5 enquanto aguarda', async (t) => {
  const server = createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', Connection: 'close' }).end('{"ready":true}')
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  t.after(() => server.close())
  const seen = []
  await waitForReady({
    port: server.address().port, readinessPath: '/__ready', timeoutMs: 2_000,
    onProgress: (progress) => { seen.push(progress) },
  })
  assert.deepEqual(seen, [{ step: 5, total: 5, message: 'Waiting for the local runtime to respond…' }])
})

test('buildRuntimeEnv passa o perfil e o admin inicial só quando existem', () => {
  const base = buildRuntimeEnv({ port: 4000, dataDir: '/tmp/data' })
  assert.equal(base.PORT, '4000')
  assert.equal(base.THINKIAC_DATA_DIR, '/tmp/data')
  assert.equal(base.LOGOS_DATA_DIR, '/tmp/data')
  assert.equal(base.THINKIAC_PROFILE, undefined)
  assert.equal(base.INITIAL_AUTH_USER, undefined)
  const withProfile = buildRuntimeEnv({
    port: 4000,
    dataDir: '/tmp/data',
    profileFile: '/tmp/perfil/profile.json',
    initialAdmin: { username: 'joao', email: 'joao@exemplo.com', password: 'uma senha longa', name: 'João' },
  })
  assert.equal(withProfile.THINKIAC_PROFILE, '/tmp/perfil/profile.json')
  assert.equal(withProfile.INITIAL_AUTH_USER, 'joao')
  assert.equal(withProfile.INITIAL_AUTH_EMAIL, 'joao@exemplo.com')
  assert.equal(withProfile.INITIAL_AUTH_PASSWORD, 'uma senha longa')
  assert.equal(withProfile.INITIAL_AUTH_NAME, 'João')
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
  assert.match(content, /local runtime log/)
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
