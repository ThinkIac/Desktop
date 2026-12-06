// Perfis locais do Desktop: store em userData + validação + credenciais do
// admin guardadas com safeStorage (nunca em texto simples).
//
// O store vive em <userData>/profiles.json:
//   { version: 1, profiles: [{ id, slug, name, base, createdAt, lastUsedAt,
//                               adminUsername, adminEmail,
//                               adminPasswordEncrypted }] }
// Cada perfil tem o seu rootDir em <userData>/profiles/<id>/ (runtime,
// data, port, runtime.log, profile.json + profile.lock.json).
// O `slug` é o `name` do manifesto do perfil (tem de casar com /^[\w-]+$/
// do launcher/profile.mjs); o `name` é o rótulo que o usuário vê.
//
// Este módulo não importa 'electron': o safeStorage é injetado
// ({ isEncryptionAvailable, encryptString, decryptString }) para o
// módulo ser testável com node --test.
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export const STORE_VERSION = 1
export const PROFILE_BASES = ['default']
export const MIN_PASSWORD_LENGTH = 12
export const MAX_PROFILE_NAME_LENGTH = 64

const USERNAME_RE = /^[a-z0-9]([a-z0-9-]{1,61}[a-z0-9])?$/
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
// Mesmo conjunto do ThinkIac/auth (services/local-users.js).
export const RESERVED_USERNAMES = new Set([
  'www', 'admin', 'api', 'root', 'mail', 'ftp',
  'portainer', 'npm', 'proxy', 'gateway', 'static', 'cdn',
  'app', 'docker', 'localhost', 'thinkiac', 'ns1', 'ns2', 'auth', 'cloud',
])

// Validação do username do admin — espelha validateUsername do auth.
export function validateUsername(raw) {
  const username = String(raw || '').trim().toLowerCase()
  if (username.length < 3 || username.length > 63) {
    return { valid: false, reason: 'O usuário deve ter entre 3 e 63 caracteres.' }
  }
  if (!USERNAME_RE.test(username)) {
    return { valid: false, reason: 'Use apenas letras minúsculas, números e hífen (sem começar/terminar com hífen).' }
  }
  if (RESERVED_USERNAMES.has(username)) {
    return { valid: false, reason: 'Esse usuário é reservado.' }
  }
  return { valid: true, username }
}

export function validateEmail(raw) {
  const email = String(raw || '').trim().toLowerCase()
  if (!EMAIL_RE.test(email)) return { valid: false, reason: 'Informe um e-mail válido.' }
  return { valid: true, email }
}

export function validatePassword(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    return { valid: false, reason: `A senha precisa de pelo menos ${MIN_PASSWORD_LENGTH} caracteres.` }
  }
  return { valid: true }
}

// Valida o admin que nasce com o perfil (provisionInitialAdmin do auth
// exige username + e-mail + senha juntos).
export function validateAdmin(input = {}) {
  const errors = {}
  const username = validateUsername(input.username)
  if (!username.valid) errors.username = username.reason
  const email = validateEmail(input.email)
  if (!email.valid) errors.email = email.reason
  const password = validatePassword(input.password)
  if (!password.valid) errors.password = password.reason
  if (Object.keys(errors).length) return { valid: false, errors }
  return {
    valid: true,
    admin: {
      username: username.username,
      email: email.email,
      password: input.password,
      name: String(input.name || '').trim() || username.username,
    },
  }
}

export function validateProfileName(raw) {
  const name = String(raw || '').trim()
  if (!name) return { valid: false, reason: 'Informe um nome para o perfil.' }
  if (name.length > MAX_PROFILE_NAME_LENGTH) {
    return { valid: false, reason: `O nome pode ter no máximo ${MAX_PROFILE_NAME_LENGTH} caracteres.` }
  }
  if (/[/\\]/.test(name) || /[\u0000-\u001f]/.test(name)) {
    return { valid: false, reason: 'O nome não pode conter barras nem caracteres de controle.' }
  }
  return { valid: true, name }
}

// Deriva o slug (nome do manifesto) a partir do nome de exibição.
export function slugifyProfileName(name) {
  const combining = new RegExp('[\\u0300-\\u036f]', 'g')
  const slug = String(name || '')
    .normalize('NFD').replace(combining, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 63)
  return slug || 'perfil'
}

export function uniqueSlug(profiles, baseSlug) {
  const taken = new Set(profiles.map((profile) => profile.slug))
  if (!taken.has(baseSlug)) return baseSlug
  for (let n = 2; n < 1000; n++) {
    const candidate = `${baseSlug}-${n}`
    if (!taken.has(candidate)) return candidate
  }
  return `${baseSlug}-${randomUUID().slice(0, 8)}`
}

export function profilesFile(userDataDir) {
  return join(userDataDir, 'profiles.json')
}

export function profileRootDir(userDataDir, profile) {
  return join(userDataDir, 'profiles', profile.id)
}

export function profileDataDir(userDataDir, profile) {
  return join(profileRootDir(userDataDir, profile), 'data')
}

export function profileManifestPath(userDataDir, profile) {
  return join(profileRootDir(userDataDir, profile), 'profile.json')
}

export function profileLockPath(userDataDir, profile) {
  return join(profileRootDir(userDataDir, profile), 'profile.lock.json')
}

export async function loadProfiles(userDataDir) {
  try {
    const parsed = JSON.parse(await readFile(profilesFile(userDataDir), 'utf8'))
    if (!parsed || parsed.version !== STORE_VERSION || !Array.isArray(parsed.profiles)) {
      throw new Error('Store de perfis incompatível.')
    }
    return { version: STORE_VERSION, profiles: parsed.profiles }
  } catch (error) {
    if (error.code === 'ENOENT') return { version: STORE_VERSION, profiles: [] }
    throw new Error(`Não foi possível ler o store de perfis: ${error.message}`)
  }
}

export async function saveProfiles(userDataDir, store) {
  const file = profilesFile(userDataDir)
  await mkdir(userDataDir, { recursive: true })
  const tmp = `${file}.tmp-${process.pid}`
  await writeFile(tmp, JSON.stringify({ version: STORE_VERSION, profiles: store.profiles }, null, 2))
  await rename(tmp, file)
  return store
}

export function encryptAdminPassword(safeStorage, password) {
  if (!safeStorage?.isEncryptionAvailable?.()) {
    throw new Error('A criptografia do sistema não está disponível nesta máquina: não é possível guardar a senha do admin com segurança.')
  }
  return Buffer.from(safeStorage.encryptString(password)).toString('base64')
}

export function decryptAdminPassword(safeStorage, encrypted) {
  if (!encrypted) throw new Error('O perfil não tem senha do admin guardada.')
  return safeStorage.decryptString(Buffer.from(encrypted, 'base64'))
}

// Cria o registro do perfil (só o store; o rootDir e o manifesto são
// criados no primeiro boot do perfil).
export async function createProfile({ userDataDir, safeStorage, name, base = 'default', admin }) {
  const checkedName = validateProfileName(name)
  if (!checkedName.valid) throw Object.assign(new Error(checkedName.reason), { field: 'name' })
  if (!PROFILE_BASES.includes(base)) {
    throw Object.assign(new Error(`Base de perfil desconhecida: ${base}.`), { field: 'base' })
  }
  const checkedAdmin = validateAdmin(admin)
  if (!checkedAdmin.valid) {
    const [field] = Object.keys(checkedAdmin.errors)
    throw Object.assign(new Error(checkedAdmin.errors[field]), { field, errors: checkedAdmin.errors })
  }
  const store = await loadProfiles(userDataDir)
  if (store.profiles.some((profile) => profile.name.toLowerCase() === checkedName.name.toLowerCase())) {
    throw Object.assign(new Error(`Já existe um perfil chamado "${checkedName.name}".`), { field: 'name' })
  }
  const encrypted = encryptAdminPassword(safeStorage, checkedAdmin.admin.password)
  const record = {
    id: randomUUID(),
    slug: uniqueSlug(store.profiles, slugifyProfileName(checkedName.name)),
    name: checkedName.name,
    base,
    createdAt: new Date().toISOString(),
    lastUsedAt: null,
    adminUsername: checkedAdmin.admin.username,
    adminEmail: checkedAdmin.admin.email,
    adminPasswordEncrypted: encrypted,
  }
  store.profiles.push(record)
  await saveProfiles(userDataDir, store)
  return record
}

export async function markProfileUsed(userDataDir, id) {
  const store = await loadProfiles(userDataDir)
  const profile = store.profiles.find((item) => item.id === id)
  if (!profile) return null
  profile.lastUsedAt = new Date().toISOString()
  await saveProfiles(userDataDir, store)
  return profile
}

export async function removeProfileRecord(userDataDir, id) {
  const store = await loadProfiles(userDataDir)
  const profile = store.profiles.find((item) => item.id === id)
  if (!profile) return null
  store.profiles = store.profiles.filter((item) => item.id !== id)
  await saveProfiles(userDataDir, store)
  return profile
}

// Copia o perfil base (default) do Runtime instalado para o rootDir do
// perfil, com o nome do manifesto trocado pelo slug. O launcher resolve o
// lock pelo caminho do manifesto (profile.json -> profile.lock.json), por
// isso os dois ficheiros têm de ficar lado a lado. Idempotente: se já
// existirem com o mesmo conteúdo, reutiliza-os; se o lock do Runtime
// instalado mudou (atualização do Runtime), o lock do perfil é atualizado
// — o que muda o fingerprint e instala uma nova geração no próximo boot,
// como um profile:update.
export async function ensureProfileManifest({ installedDir, rootDir, slug }) {
  const profileFile = join(rootDir, 'profile.json')
  const lockFile = join(rootDir, 'profile.lock.json')
  let manifest
  let lock
  try {
    manifest = JSON.parse(await readFile(join(installedDir, 'profiles', 'default.json'), 'utf8'))
    lock = await readFile(join(installedDir, 'profiles', 'default.lock.json'), 'utf8')
  } catch {
    throw new Error('O Runtime instalado não traz profiles/default.json; atualiza o Runtime.')
  }
  if (manifest?.version !== 1 || !manifest?.dependencies || typeof manifest.dependencies !== 'object') {
    throw new Error('O manifesto do perfil base é inválido.')
  }
  try {
    const existing = JSON.parse(await readFile(profileFile, 'utf8'))
    const existingLock = await readFile(lockFile, 'utf8')
    if (existing?.name === slug && existingLock === lock) return { profileFile, lockFile }
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error
  }
  await mkdir(rootDir, { recursive: true })
  await writeFile(profileFile, JSON.stringify({ ...manifest, name: slug }, null, 2))
  await writeFile(lockFile, lock)
  return { profileFile, lockFile }
}

export async function removeProfileDir(userDataDir, profile) {
  await rm(profileRootDir(userDataDir, profile), { recursive: true, force: true })
}
