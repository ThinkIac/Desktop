import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compareVersions, createAppUpdater, formatDownloadProgress, isUpdateNewer } from '../electron/app-update.mjs'

// Fake autoUpdater: records calls and lets the test drive events.
class FakeAutoUpdater {
  constructor() {
    this.listeners = new Map()
    this.checkCalls = 0
    this.downloadCalls = 0
    this.quitCalls = 0
  }

  on(event, callback) {
    if (!this.listeners.has(event)) this.listeners.set(event, [])
    this.listeners.get(event).push(callback)
  }

  emit(event, payload) {
    for (const callback of this.listeners.get(event) ?? []) callback(payload)
  }

  async checkForUpdates() {
    this.checkCalls += 1
  }

  async downloadUpdate() {
    this.downloadCalls += 1
  }

  quitAndInstall() {
    this.quitCalls += 1
  }
}

const updater = (overrides = {}) => createAppUpdater({
  autoUpdater: new FakeAutoUpdater(),
  isPackaged: true,
  currentVersion: '1.0.0-ci.12',
  onState: () => {},
  ...overrides,
})

test('compareVersions: CI builds order numerically', () => {
  assert.equal(compareVersions('1.0.0-ci.12', '1.0.0-ci.13'), -1)
  assert.equal(compareVersions('1.0.0-ci.13', '1.0.0-ci.12'), 1)
  assert.equal(compareVersions('1.0.0-ci.2', '1.0.0-ci.10'), -1)
  assert.equal(compareVersions('1.0.0-ci.12', '1.0.0-ci.12'), 0)
})

test('compareVersions: a release beats its prereleases', () => {
  assert.equal(compareVersions('1.0.0', '1.0.0-ci.99'), 1)
  assert.equal(compareVersions('1.0.0-ci.99', '1.0.0'), -1)
})

test('compareVersions: unparsable versions sort below parsable ones', () => {
  assert.equal(compareVersions('banana', '1.0.0'), -1)
  assert.equal(compareVersions('1.0.0', 'banana'), 1)
  assert.equal(compareVersions('banana', 'apple'), 0)
})

test('isUpdateNewer: only a newer version is an update', () => {
  assert.equal(isUpdateNewer('1.0.0-ci.12', '1.0.0-ci.13'), true)
  assert.equal(isUpdateNewer('1.0.0-ci.13', '1.0.0-ci.12'), false)
  assert.equal(isUpdateNewer('1.0.0-ci.12', '1.0.0-ci.12'), false)
})

test('formatDownloadProgress: clamps and rounds', () => {
  assert.equal(formatDownloadProgress(42.6), '43%')
  assert.equal(formatDownloadProgress(-5), '0%')
  assert.equal(formatDownloadProgress(150), '100%')
  assert.equal(formatDownloadProgress(Number.NaN), '0%')
})

test('state walk: checking -> available -> downloading -> downloaded -> restart', async () => {
  const fake = new FakeAutoUpdater()
  const states = []
  const appUpdater = createAppUpdater({
    autoUpdater: fake,
    isPackaged: true,
    currentVersion: '1.0.0-ci.12',
    onState: (state) => states.push(state.status),
  })
  assert.equal(appUpdater.getState().status, 'idle')

  const checking = appUpdater.check()
  assert.equal(appUpdater.getState().status, 'checking')
  await checking
  fake.emit('update-available', { version: '1.0.0-ci.13' })
  assert.equal(appUpdater.getState().status, 'available')
  assert.equal(appUpdater.getState().latestVersion, '1.0.0-ci.13')

  const downloading = appUpdater.download()
  assert.equal(appUpdater.getState().status, 'downloading')
  fake.emit('download-progress', { percent: 42.6 })
  assert.equal(appUpdater.getState().percent, 43)
  await downloading
  fake.emit('update-downloaded', { version: '1.0.0-ci.13' })
  assert.equal(appUpdater.getState().status, 'downloaded')

  appUpdater.restart()
  assert.equal(fake.quitCalls, 1)
  assert.deepEqual(states, ['checking', 'available', 'downloading', 'downloading', 'downloaded'])
})

test('restart is refused before a download completes', () => {
  const fake = new FakeAutoUpdater()
  const appUpdater = updater({ autoUpdater: fake })
  appUpdater.restart()
  assert.equal(fake.quitCalls, 0)
  assert.equal(appUpdater.getState().status, 'idle')
})

test('update errors surface in state', async () => {
  const fake = new FakeAutoUpdater()
  const appUpdater = createAppUpdater({
    autoUpdater: fake,
    isPackaged: true,
    currentVersion: '1.0.0-ci.12',
    onState: () => {},
  })
  fake.emit('error', new Error('Network unreachable'))
  assert.equal(appUpdater.getState().status, 'error')
  assert.equal(appUpdater.getState().error, 'Network unreachable')
})

test('dev builds report self-update as unavailable', async () => {
  const fake = new FakeAutoUpdater()
  const appUpdater = createAppUpdater({
    autoUpdater: fake,
    isPackaged: false,
    currentVersion: '1.0.0',
    onState: () => {},
  })
  assert.equal(appUpdater.getState().status, 'unavailable')
  await appUpdater.check()
  assert.equal(fake.checkCalls, 0)
})
