import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildExportMetadata,
  cloneDisplayName,
  copyProfileContents,
  createCloneRecord,
  createProfile,
  createProfileFromExport,
  createQuickProfile,
  decryptAdminPassword,
  deleteBlueprint,
  deriveQuickAdmin,
  formatBytes,
  generateAdminPassword,
  listBlueprints,
  loadProfiles,
  packageCountFromLockText,
  saveBlueprint,
  validateExportMetadata,
} from '../electron/profiles.mjs'

const fakeSafeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (text) => Buffer.from(`enc:${text}`, 'utf8'),
  decryptString: (buffer) => buffer.toString('utf8').replace(/^enc:/, ''),
}

async function tempUserData(t) {
  const dir = await mkdtemp(join(tmpdir(), 'thinkiac-localwp-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

async function makeProfile(t, userData, name = 'Work') {
  return createProfile({
    userDataDir: userData,
    safeStorage: fakeSafeStorage,
    name,
    base: 'default',
    admin: { username: 'joao', email: 'joao@example.com', password: 'a long password' },
  })
}

test('generateAdminPassword is long, varied and uses only the allowed alphabet', () => {
  const first = generateAdminPassword()
  const second = generateAdminPassword()
  assert.ok(first.length >= 12)
  assert.notEqual(first, second)
  assert.match(first, /^[a-zA-Z0-9!@#$%&*]+$/)
  assert.equal(generateAdminPassword(20).length, 20)
})

test('deriveQuickAdmin derives username and email from the slug', () => {
  assert.deepEqual(deriveQuickAdmin('Work', 'work'), { username: 'work', email: 'work@local.thinkiac' })
  assert.deepEqual(deriveQuickAdmin('Admin', 'admin'), { username: 'admin-user', email: 'admin@local.thinkiac' })
  assert.deepEqual(deriveQuickAdmin('A', 'a'), { username: 'user-a', email: 'a@local.thinkiac' })
})

test('createQuickProfile creates a profile with a generated password, never in plain text', async (t) => {
  const userData = await tempUserData(t)
  const { profile, password, username, email } = await createQuickProfile({
    userDataDir: userData,
    safeStorage: fakeSafeStorage,
    name: 'Work',
  })
  assert.equal(profile.name, 'Work')
  assert.equal(profile.base, 'default')
  assert.equal(username, 'work')
  assert.equal(email, 'work@local.thinkiac')
  assert.ok(password.length >= 12)
  assert.equal(profile.adminUsername, 'work')
  assert.equal(profile.adminEmail, 'work@local.thinkiac')
  const raw = await readFile(join(userData, 'profiles.json'), 'utf8')
  assert.ok(!raw.includes(password), 'the generated password cannot be in plain text in the store')
  assert.equal(decryptAdminPassword(fakeSafeStorage, profile.adminPasswordEncrypted), password)
})

test('createQuickProfile rejects a duplicate name', async (t) => {
  const userData = await tempUserData(t)
  await createQuickProfile({ userDataDir: userData, safeStorage: fakeSafeStorage, name: 'Work' })
  await assert.rejects(
    createQuickProfile({ userDataDir: userData, safeStorage: fakeSafeStorage, name: 'work' }),
    /already exists/,
  )
})

test('blueprints can be saved, listed, used as a base and deleted', async (t) => {
  const userData = await tempUserData(t)
  const source = await makeProfile(t, userData, 'Work')
  const blueprint = await saveBlueprint({
    userDataDir: userData,
    name: 'Work blueprint',
    base: source.base,
    sourceProfileId: source.id,
  })
  assert.equal(blueprint.base, 'default')
  assert.deepEqual((await listBlueprints(userData)).map((item) => item.id), [blueprint.id])
  await assert.rejects(
    saveBlueprint({ userDataDir: userData, name: 'Work blueprint', base: 'default' }),
    /already exists/,
  )
  const created = await createProfile({
    userDataDir: userData,
    safeStorage: fakeSafeStorage,
    name: 'From blueprint',
    base: `blueprint:${blueprint.id}`,
    admin: { username: 'maria', email: 'maria@example.com', password: 'a long password' },
  })
  assert.equal(created.base, 'default')
  const deleted = await deleteBlueprint(userData, blueprint.id)
  assert.equal(deleted.id, blueprint.id)
  assert.deepEqual(await listBlueprints(userData), [])
})

test('cloneDisplayName appends (copy) and respects the name limit', () => {
  assert.equal(cloneDisplayName('Work'), 'Work (copy)')
  assert.equal(cloneDisplayName('a'.repeat(64)).length, 64)
  assert.ok(cloneDisplayName('a'.repeat(64)).endsWith(' (copy)'))
})

test('export metadata validates and round-trips through createProfileFromExport', async (t) => {
  const userData = await tempUserData(t)
  const source = await makeProfile(t, userData, 'Work')
  const metadata = buildExportMetadata(source)
  assert.equal(metadata.format, 'thinkiac-profile-export')
  assert.equal(validateExportMetadata(metadata).valid, true)
  assert.equal(validateExportMetadata({ format: 'other' }).valid, false)
  assert.equal(validateExportMetadata(null).valid, false)
  const imported = await createProfileFromExport({
    userDataDir: userData,
    name: 'Work imported',
    base: metadata.base,
    adminUsername: metadata.adminUsername,
    adminEmail: metadata.adminEmail,
    adminPasswordEncrypted: metadata.adminPasswordEncrypted,
  })
  assert.equal(imported.adminUsername, 'joao')
  assert.equal(decryptAdminPassword(fakeSafeStorage, imported.adminPasswordEncrypted), 'a long password')
})

test('createCloneRecord duplicates the record with a new id and (copy) name', async (t) => {
  const userData = await tempUserData(t)
  const source = await makeProfile(t, userData, 'Work')
  const clone = await createCloneRecord({ userDataDir: userData, source })
  assert.notEqual(clone.id, source.id)
  assert.equal(clone.name, 'Work (copy)')
  assert.equal(clone.base, source.base)
  assert.equal(clone.adminUsername, source.adminUsername)
  assert.equal((await loadProfiles(userData)).profiles.length, 2)
})

test('packageCountFromLockText and formatBytes', () => {
  assert.equal(packageCountFromLockText(JSON.stringify({ dependencies: { a: {}, b: {} } })), 2)
  assert.equal(packageCountFromLockText('not json'), 0)
  assert.equal(packageCountFromLockText(JSON.stringify({})), 0)
  assert.equal(formatBytes(500), '500 B')
  assert.equal(formatBytes(2048), '2.0 KB')
  assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MB')
})

test('copyProfileContents copies data and manifest but not runtime, ports, logs or boot marker', async (t) => {
  const userData = await tempUserData(t)
  const sourceRoot = join(userData, 'source')
  const destRoot = join(userData, 'dest')
  await mkdir(join(sourceRoot, 'data', 'db'), { recursive: true })
  await mkdir(join(sourceRoot, 'runtime', 'v1'), { recursive: true })
  await writeFile(join(sourceRoot, 'profile.json'), '{"name":"work"}')
  await writeFile(join(sourceRoot, 'profile.lock.json'), '{}')
  await writeFile(join(sourceRoot, 'data', 'db', 'x.db'), 'data')
  await writeFile(join(sourceRoot, 'runtime', 'v1', 'node.exe'), 'big')
  await writeFile(join(sourceRoot, 'port'), '4567')
  await writeFile(join(sourceRoot, 'runtime.log'), 'logs')
  await writeFile(join(sourceRoot, '.thinkiac-booted'), '{}')
  await copyProfileContents({ sourceRoot, destRoot })
  assert.equal(await readFile(join(destRoot, 'profile.json'), 'utf8'), '{"name":"work"}')
  assert.equal(await readFile(join(destRoot, 'data', 'db', 'x.db'), 'utf8'), 'data')
  await assert.rejects(readFile(join(destRoot, 'runtime', 'v1', 'node.exe'), 'utf8'))
  await assert.rejects(readFile(join(destRoot, 'port'), 'utf8'))
  await assert.rejects(readFile(join(destRoot, 'runtime.log'), 'utf8'))
  await assert.rejects(readFile(join(destRoot, '.thinkiac-booted'), 'utf8'))
})
