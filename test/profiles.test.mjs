import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  MIN_PASSWORD_LENGTH,
  createCloudEnvironment,
  createProfile,
  decryptAdminPassword,
  encryptAdminPassword,
  ensureProfileManifest,
  loadProfiles,
  markProfileUsed,
  profileWithNewAdminPassword,
  removeProfileRecord,
  slugifyProfileName,
  uniqueSlug,
  updateStoredAdminPassword,
  validateAdmin,
  validatePassword,
  validateProfileName,
  validateUsername,
} from '../electron/profiles.mjs'

const fakeSafeStorage = {
  isEncryptionAvailable: () => true,
  encryptString: (text) => Buffer.from(`enc:${text}`, 'utf8'),
  decryptString: (buffer) => buffer.toString('utf8').replace(/^enc:/, ''),
}
const unavailableSafeStorage = {
  isEncryptionAvailable: () => false,
  encryptString: () => { throw new Error('indisponível') },
  decryptString: () => { throw new Error('indisponível') },
}

async function tempUserData(t) {
  const dir = await mkdtemp(join(tmpdir(), 'thinkiac-profiles-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  return dir
}

test('valida o username do admin com as regras do auth', () => {
  assert.deepEqual(validateUsername('joao-1'), { valid: true, username: 'joao-1' })
  assert.equal(validateUsername('Joao').username, 'joao')
  assert.equal(validateUsername('admin').valid, false)
  assert.equal(validateUsername('ab').valid, false)
  assert.equal(validateUsername('-joao').valid, false)
  assert.equal(validateUsername('joao-').valid, false)
  assert.equal(validateUsername('joao_1').valid, false)
})

test('valida a senha do admin (mínimo de 12 caracteres)', () => {
  assert.equal(validatePassword('curta').valid, false)
  assert.equal(validatePassword('a'.repeat(MIN_PASSWORD_LENGTH)).valid, true)
  assert.equal(validatePassword('a'.repeat(MIN_PASSWORD_LENGTH)).valid, true)
  assert.equal(MIN_PASSWORD_LENGTH, 12)
})

test('validateAdmin devolve o erro por campo', () => {
  const result = validateAdmin({ username: 'admin', email: 'nao-email', password: 'curta' })
  assert.equal(result.valid, false)
  assert.ok(result.errors.username)
  assert.ok(result.errors.email)
  assert.ok(result.errors.password)
  const ok = validateAdmin({ username: 'joao', email: 'Joao@Exemplo.com', password: 'uma senha longa' })
  assert.equal(ok.valid, true)
  assert.equal(ok.admin.email, 'joao@exemplo.com')
})

test('slugify tira acentos e gera um nome de manifesto válido', () => {
  assert.equal(slugifyProfileName('Trabalho João'), 'trabalho-joao')
  assert.equal(slugifyProfileName('Café & Cia!'), 'cafe-cia')
  assert.equal(slugifyProfileName('  '), 'profile')
  assert.match(slugifyProfileName('Meu Perfil 2'), /^[\w-]+$/)
  assert.equal(slugifyProfileName('a'.repeat(100)).length <= 63, true)
})

test('uniqueSlug evita colisões', () => {
  const profiles = [{ slug: 'trabalho' }, { slug: 'trabalho-2' }]
  assert.equal(uniqueSlug(profiles, 'trabalho'), 'trabalho-3')
  assert.equal(uniqueSlug(profiles, 'pessoal'), 'pessoal')
})

test('valida o nome de exibição do perfil', () => {
  assert.equal(validateProfileName('').valid, false)
  assert.equal(validateProfileName('a/b').valid, false)
  assert.equal(validateProfileName('Trabalho').name, 'Trabalho')
})

test('cria o perfil com a senha cifrada, nunca em texto simples', async (t) => {
  const userData = await tempUserData(t)
  const record = await createProfile({
    userDataDir: userData,
    safeStorage: fakeSafeStorage,
    name: 'Trabalho',
    base: 'default',
    admin: { username: 'joao', email: 'joao@exemplo.com', password: 'uma senha longa' },
  })
  assert.equal(record.name, 'Trabalho')
  assert.equal(record.slug, 'trabalho')
  assert.equal(record.base, 'default')
  assert.equal(record.adminUsername, 'joao')
  assert.equal(record.adminEmail, 'joao@exemplo.com')
  assert.ok(record.adminPasswordEncrypted)
  const raw = await readFile(join(userData, 'profiles.json'), 'utf8')
  assert.ok(!raw.includes('uma senha longa'), 'a senha não pode ficar em texto simples no store')
  assert.equal(decryptAdminPassword(fakeSafeStorage, record.adminPasswordEncrypted), 'uma senha longa')
  const store = await loadProfiles(userData)
  assert.equal(store.profiles.length, 1)
  assert.equal(store.profiles[0].id, record.id)
})

test('rejeita nomes de perfil duplicados', async (t) => {
  const userData = await tempUserData(t)
  const input = {
    userDataDir: userData,
    safeStorage: fakeSafeStorage,
    name: 'Trabalho',
    base: 'default',
    admin: { username: 'joao', email: 'joao@exemplo.com', password: 'uma senha longa' },
  }
  await createProfile(input)
  await assert.rejects(createProfile({ ...input, admin: { ...input.admin, username: 'maria', email: 'maria@exemplo.com' } }), /already exists/)
})

test('falha a criação quando a criptografia do sistema não está disponível', async (t) => {
  const userData = await tempUserData(t)
  await assert.rejects(createProfile({
    userDataDir: userData,
    safeStorage: unavailableSafeStorage,
    name: 'Trabalho',
    base: 'default',
    admin: { username: 'joao', email: 'joao@exemplo.com', password: 'uma senha longa' },
  }), /System encryption is not available/)
  assert.deepEqual(await loadProfiles(userData), { version: 1, profiles: [], blueprints: [] })
})

test('encryptAdminPassword falha sem safeStorage', () => {
  assert.throws(() => encryptAdminPassword(unavailableSafeStorage, 'uma senha longa'), /System encryption is not available/)
})

test('markProfileUsed e removeProfileRecord', async (t) => {
  const userData = await tempUserData(t)
  const record = await createProfile({
    userDataDir: userData,
    safeStorage: fakeSafeStorage,
    name: 'Trabalho',
    base: 'default',
    admin: { username: 'joao', email: 'joao@exemplo.com', password: 'uma senha longa' },
  })
  const marked = await markProfileUsed(userData, record.id)
  assert.ok(marked.lastUsedAt)
  const removed = await removeProfileRecord(userData, record.id)
  assert.equal(removed.id, record.id)
  assert.deepEqual((await loadProfiles(userData)).profiles, [])
})

test('ensureProfileManifest copia o default com o nome do perfil e é idempotente', async (t) => {
  const userData = await tempUserData(t)
  const installedDir = join(userData, 'installed')
  await mkdir(join(installedDir, 'profiles'), { recursive: true })
  const manifest = { version: 1, name: 'default', dependencies: { auth: 'ThinkIac/auth#main' } }
  const lock = { version: 1, dependencies: { auth: { source: 'ThinkIac/auth#main', commit: 'a'.repeat(40) } } }
  await writeFile(join(installedDir, 'profiles', 'default.json'), JSON.stringify(manifest))
  await writeFile(join(installedDir, 'profiles', 'default.lock.json'), JSON.stringify(lock))
  const rootDir = join(userData, 'profiles', 'abc')
  const first = await ensureProfileManifest({ installedDir, rootDir, slug: 'trabalho' })
  assert.equal(first.profileFile, join(rootDir, 'profile.json'))
  const written = JSON.parse(await readFile(first.profileFile, 'utf8'))
  assert.equal(written.name, 'trabalho')
  assert.deepEqual(written.dependencies, manifest.dependencies)
  assert.deepEqual(JSON.parse(await readFile(first.lockFile, 'utf8')), lock)
  const second = await ensureProfileManifest({ installedDir, rootDir, slug: 'trabalho' })
  assert.deepEqual(second, first)
})

test('ensureProfileManifest atualiza o lock quando o do Runtime muda', async (t) => {
  const userData = await tempUserData(t)
  const installedDir = join(userData, 'installed')
  await mkdir(join(installedDir, 'profiles'), { recursive: true })
  const manifest = { version: 1, name: 'default', dependencies: { auth: 'ThinkIac/auth#main' } }
  const lockV1 = { version: 1, dependencies: { auth: { source: 'ThinkIac/auth#main', commit: 'a'.repeat(40) } } }
  await writeFile(join(installedDir, 'profiles', 'default.json'), JSON.stringify(manifest))
  await writeFile(join(installedDir, 'profiles', 'default.lock.json'), JSON.stringify(lockV1))
  const rootDir = join(userData, 'profiles', 'abc')
  await ensureProfileManifest({ installedDir, rootDir, slug: 'trabalho' })
  const lockV2 = { version: 1, dependencies: { auth: { source: 'ThinkIac/auth#main', commit: 'b'.repeat(40) } } }
  await writeFile(join(installedDir, 'profiles', 'default.lock.json'), JSON.stringify(lockV2))
  await ensureProfileManifest({ installedDir, rootDir, slug: 'trabalho' })
  assert.deepEqual(JSON.parse(await readFile(join(rootDir, 'profile.lock.json'), 'utf8')), lockV2)
})

test('ensureProfileManifest falha sem o perfil base no Runtime', async (t) => {
  const userData = await tempUserData(t)
  await assert.rejects(
    ensureProfileManifest({ installedDir: join(userData, 'vazio'), rootDir: join(userData, 'p'), slug: 'x' }),
    /does not include profiles\/default\.json/,
  )
})

test('profileWithNewAdminPassword replaces the stored password, encrypted', () => {
  const record = { id: '1', name: 'Trabalho', adminPasswordEncrypted: 'old' }
  const updated = profileWithNewAdminPassword(record, fakeSafeStorage, 'a new long password')
  assert.equal(updated.id, '1')
  assert.equal(updated.name, 'Trabalho')
  assert.notEqual(updated.adminPasswordEncrypted, 'old')
  assert.equal(decryptAdminPassword(fakeSafeStorage, updated.adminPasswordEncrypted), 'a new long password')
  assert.equal(record.adminPasswordEncrypted, 'old', 'the original record is not mutated')
  assert.throws(() => profileWithNewAdminPassword(record, fakeSafeStorage, 'short'), /at least 12 characters/)
})

test('updateStoredAdminPassword persists the new encrypted password', async (t) => {
  const userData = await tempUserData(t)
  const record = await createProfile({
    userDataDir: userData,
    safeStorage: fakeSafeStorage,
    name: 'Trabalho',
    base: 'default',
    admin: { username: 'joao', email: 'joao@exemplo.com', password: 'uma senha longa' },
  })
  const updated = await updateStoredAdminPassword({ userDataDir: userData, safeStorage: fakeSafeStorage, id: record.id, newPassword: 'a new long password' })
  assert.equal(updated.id, record.id)
  assert.equal(decryptAdminPassword(fakeSafeStorage, updated.adminPasswordEncrypted), 'a new long password')
  const raw = await readFile(join(userData, 'profiles.json'), 'utf8')
  assert.ok(!raw.includes('a new long password'), 'the new password must not be stored in plain text')
  assert.equal((await loadProfiles(userData)).profiles[0].adminPasswordEncrypted, updated.adminPasswordEncrypted)
  assert.equal(await updateStoredAdminPassword({ userDataDir: userData, safeStorage: fakeSafeStorage, id: 'missing', newPassword: 'a new long password' }), null)
})


test('createCloudEnvironment stores a link-only environment', async (t) => {
  const userData = await tempUserData(t)
  const record = await createCloudEnvironment({
    userDataDir: userData,
    name: 'Team Cloud',
    url: 'https://thinkiac.cloud/view/auth',
  })
  assert.equal(record.kind, 'cloud')
  assert.equal(record.cloudUrl, 'https://thinkiac.cloud/view/auth')
  assert.equal(record.adminPasswordEncrypted, '')
  assert.equal((await loadProfiles(userData)).profiles.length, 1)
  assert.equal((await loadProfiles(userData)).profiles[0].kind, 'cloud')
})

test('createCloudEnvironment rejects bad links and duplicate names', async (t) => {
  const userData = await tempUserData(t)
  await assert.rejects(
    createCloudEnvironment({ userDataDir: userData, name: 'Cloud', url: 'http://thinkiac.cloud/view/auth' }),
    /must use https/,
  )
  await assert.rejects(
    createCloudEnvironment({ userDataDir: userData, name: 'Cloud', url: 'not a link' }),
    /valid link/,
  )
  await createCloudEnvironment({ userDataDir: userData, name: 'Cloud', url: 'https://thinkiac.cloud/view/auth' })
  await assert.rejects(
    createCloudEnvironment({ userDataDir: userData, name: 'cloud', url: 'https://thinkiac.cloud/view/auth' }),
    /already exists/,
  )
})
