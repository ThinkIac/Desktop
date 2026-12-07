// Local environments for the Desktop: store in userData + validation +
// admin credentials kept with safeStorage (never in plain text).
//
// The store lives in <userData>/profiles.json:
//   { version: 1,
//     profiles: [{ id, slug, name, base, createdAt, lastUsedAt,
//                    adminUsername, adminEmail,
//                    adminPasswordEncrypted,
//                    kind: 'local' | 'cloud', cloudUrl }],
//     blueprints: [{ id, name, base, createdAt, sourceProfileId }] }
// Each local environment has its rootDir in
// <userData>/profiles/<id>/ (runtime, data, port, runtime.log,
// profile.json + profile.lock.json). A cloud environment is only a
// record (name + link) — it has no directory, admin or runtime.
// The `slug` is the manifest name (it must match /^[\w-]+$/ from
// launcher/profile.mjs); the `name` is the label the user sees.
//
// Blueprints (LocalWP-style) are saved environment templates: a name and
// a base. Creating an environment from a blueprint uses the blueprint's
// base.
//
// This module does not import 'electron': safeStorage is injected
// ({ isEncryptionAvailable, encryptString, decryptString }) so the
// module stays testable with node --test.
import { randomInt, randomUUID } from 'node:crypto'
import { cp, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { validateCloudEnvironmentUrl } from './cloud-environments.mjs'

export const STORE_VERSION = 1
export const PROFILE_BASES = ['default']
export const MIN_PASSWORD_LENGTH = 12
export const MAX_PROFILE_NAME_LENGTH = 64
export const EXPORT_FORMAT = 'thinkiac-profile-export'
export const EXPORT_FORMAT_VERSION = 1

const USERNAME_RE = /^[a-z0-9]([a-z0-9-]{1,61}[a-z0-9])?$/
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
// Same set as ThinkIac/auth (services/local-users.js).
export const RESERVED_USERNAMES = new Set([
  'www', 'admin', 'api', 'root', 'mail', 'ftp',
  'portainer', 'npm', 'proxy', 'gateway', 'static', 'cdn',
  'app', 'docker', 'localhost', 'thinkiac', 'ns1', 'ns2', 'auth', 'cloud',
])

// Admin username validation — mirrors validateUsername from auth.
export function validateUsername(raw) {
  const username = String(raw || '').trim().toLowerCase()
  if (username.length < 3 || username.length > 63) {
    return { valid: false, reason: 'The username must be between 3 and 63 characters.' }
  }
  if (!USERNAME_RE.test(username)) {
    return { valid: false, reason: 'Use only lowercase letters, numbers and hyphens (not at the start or end).' }
  }
  if (RESERVED_USERNAMES.has(username)) {
    return { valid: false, reason: 'That username is reserved.' }
  }
  return { valid: true, username }
}

export function validateEmail(raw) {
  const email = String(raw || '').trim().toLowerCase()
  if (!EMAIL_RE.test(email)) return { valid: false, reason: 'Enter a valid email address.' }
  return { valid: true, email }
}

export function validatePassword(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    return { valid: false, reason: `The password must be at least ${MIN_PASSWORD_LENGTH} characters.` }
  }
  return { valid: true }
}

// Validates the admin created with the profile (provisionInitialAdmin in
// auth requires username + email + password together).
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
  if (!name) return { valid: false, reason: 'Enter a name for the environment.' }
  if (name.length > MAX_PROFILE_NAME_LENGTH) {
    return { valid: false, reason: `The name can be at most ${MAX_PROFILE_NAME_LENGTH} characters.` }
  }
  if (/[/\\]/.test(name) || /[\u0000-\u001f]/.test(name)) {
    return { valid: false, reason: 'The name cannot contain slashes or control characters.' }
  }
  return { valid: true, name }
}

export const validateBlueprintName = validateProfileName

// Derives the slug (manifest name) from the display name.
export function slugifyProfileName(name) {
  const combining = new RegExp('[\\u0300-\\u036f]', 'g')
  const slug = String(name || '')
    .normalize('NFD').replace(combining, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 63)
  return slug || 'profile'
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

// --- One-click creation (issue #7) -----------------------------------------
// A quick-created profile gets a derived admin: the username comes from
// the profile slug, the email defaults to <slug>@local.thinkiac, and the
// password is generated, stored with safeStorage and shown to the user
// once so it can be copied. The user can change all three later.

const PASSWORD_ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789!@#$%&*'

export function generateAdminPassword(length = 16) {
  if (length < MIN_PASSWORD_LENGTH) length = MIN_PASSWORD_LENGTH
  let password = ''
  for (let i = 0; i < length; i++) {
    password += PASSWORD_ALPHABET[randomInt(PASSWORD_ALPHABET.length)]
  }
  return password
}

export function deriveQuickAdmin(name, slug) {
  let username = slug
  if (username.length < 3) username = `user-${username}`
  if (RESERVED_USERNAMES.has(username)) username = `${username}-user`
  const checked = validateUsername(username)
  if (!checked.valid) username = `user-${slugifyProfileName(name)}`.slice(0, 63)
  return { username, email: `${slug}@local.thinkiac` }
}

// Number of packages in a profile lock / manifest (LocalWP-style detail).
export function packageCountFromLockText(lockText) {
  try {
    const lock = JSON.parse(lockText)
    const deps = lock?.dependencies
    return deps && typeof deps === 'object' ? Object.keys(deps).length : 0
  } catch {
    return 0
  }
}

export function packageCountFromManifest(manifest) {
  const deps = manifest?.dependencies
  return deps && typeof deps === 'object' ? Object.keys(deps).length : 0
}

export function formatBytes(bytes) {
  const value = Number(bytes) || 0
  if (value < 1024) return `${value} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let size = value / 1024
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit += 1
  }
  return `${size.toFixed(size < 10 ? 1 : 0)} ${units[unit]}`
}

// Display name for a cloned environment, kept within the name limit.
export function cloneDisplayName(name) {
  const suffix = ' (copy)'
  const base = String(name || 'Environment').trim()
  if ((base + suffix).length <= MAX_PROFILE_NAME_LENGTH) return base + suffix
  return base.slice(0, MAX_PROFILE_NAME_LENGTH - suffix.length) + suffix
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

export function profileLogPath(userDataDir, profile) {
  return join(profileRootDir(userDataDir, profile), 'runtime.log')
}

export function profilePortPath(userDataDir, profile) {
  return join(profileRootDir(userDataDir, profile), 'port')
}

export async function loadProfiles(userDataDir) {
  try {
    const parsed = JSON.parse(await readFile(profilesFile(userDataDir), 'utf8'))
    if (!parsed || parsed.version !== STORE_VERSION || !Array.isArray(parsed.profiles)) {
      throw new Error('Profile store is incompatible.')
    }
    return {
      version: STORE_VERSION,
      profiles: parsed.profiles.map((profile) => ({
        ...profile,
        kind: profile.kind === 'cloud' ? 'cloud' : 'local',
      })),
      blueprints: Array.isArray(parsed.blueprints) ? parsed.blueprints : [],
    }
  } catch (error) {
    if (error.code === 'ENOENT') return { version: STORE_VERSION, profiles: [], blueprints: [] }
    throw new Error(`Could not read the profile store: ${error.message}`)
  }
}

export async function saveProfiles(userDataDir, store) {
  const file = profilesFile(userDataDir)
  await mkdir(userDataDir, { recursive: true })
  const tmp = `${file}.tmp-${process.pid}`
  await writeFile(tmp, JSON.stringify({
    version: STORE_VERSION,
    profiles: store.profiles,
    blueprints: store.blueprints || [],
  }, null, 2))
  await rename(tmp, file)
  return store
}

export function encryptAdminPassword(safeStorage, password) {
  if (!safeStorage?.isEncryptionAvailable?.()) {
    throw new Error('System encryption is not available on this machine: the admin password cannot be stored securely.')
  }
  return Buffer.from(safeStorage.encryptString(password)).toString('base64')
}

export function decryptAdminPassword(safeStorage, encrypted) {
  if (!encrypted) throw new Error('This profile has no stored admin password.')
  return safeStorage.decryptString(Buffer.from(encrypted, 'base64'))
}

// Returns a copy of the profile record with the stored admin password
// replaced by the encrypted new password. Pure except for the injected
// safeStorage encryption, so it is unit-testable. Used after a successful
// POST /auth/change-password so the stored copy stays in sync with the
// runtime (a password change revokes every session, and the Desktop logs
// in with the stored password).
export function profileWithNewAdminPassword(profile, safeStorage, newPassword) {
  const checked = validatePassword(newPassword)
  if (!checked.valid) throw new Error(checked.reason)
  return { ...profile, adminPasswordEncrypted: encryptAdminPassword(safeStorage, newPassword) }
}

export async function updateStoredAdminPassword({ userDataDir, safeStorage, id, newPassword }) {
  const store = await loadProfiles(userDataDir)
  const index = store.profiles.findIndex((item) => item.id === id)
  if (index === -1) return null
  store.profiles[index] = profileWithNewAdminPassword(store.profiles[index], safeStorage, newPassword)
  await saveProfiles(userDataDir, store)
  return store.profiles[index]
}

function insertProfileRecord(store, { name, base, admin, adminPasswordEncrypted }) {
  const record = {
    id: randomUUID(),
    slug: uniqueSlug(store.profiles, slugifyProfileName(name)),
    name,
    base,
    kind: 'local',
    createdAt: new Date().toISOString(),
    lastUsedAt: null,
    adminUsername: admin.username,
    adminEmail: admin.email,
    adminPasswordEncrypted,
  }
  store.profiles.push(record)
  return record
}

function assertUniqueProfileName(store, name) {
  if (store.profiles.some((profile) => profile.name.toLowerCase() === name.toLowerCase())) {
    throw Object.assign(new Error(`An environment named "${name}" already exists.`), { field: 'name' })
  }
}

function assertKnownBase(base, blueprints = []) {
  if (PROFILE_BASES.includes(base)) return base
  const blueprint = blueprints.find((item) => item.id === base || `blueprint:${item.id}` === base)
  if (blueprint) return blueprint.base
  throw Object.assign(new Error(`Unknown profile base: ${base}.`), { field: 'base' })
}

// Creates the profile record (store only; the rootDir and manifest are
// created on the profile's first boot).
export async function createProfile({ userDataDir, safeStorage, name, base = 'default', admin }) {
  const checkedName = validateProfileName(name)
  if (!checkedName.valid) throw Object.assign(new Error(checkedName.reason), { field: 'name' })
  const store = await loadProfiles(userDataDir)
  const resolvedBase = assertKnownBase(base, store.blueprints)
  const checkedAdmin = validateAdmin(admin)
  if (!checkedAdmin.valid) {
    const [field] = Object.keys(checkedAdmin.errors)
    throw Object.assign(new Error(checkedAdmin.errors[field]), { field, errors: checkedAdmin.errors })
  }
  assertUniqueProfileName(store, checkedName.name)
  const encrypted = encryptAdminPassword(safeStorage, checkedAdmin.admin.password)
  const record = insertProfileRecord(store, {
    name: checkedName.name,
    base: resolvedBase,
    admin: checkedAdmin.admin,
    adminPasswordEncrypted: encrypted,
  })
  await saveProfiles(userDataDir, store)
  return record
}

// One-click creation: only a name (and base) is required. The admin is
// derived and the generated password is returned once, in plain text, so
// the dashboard can show it for copying. It is never written to disk.
export async function createQuickProfile({ userDataDir, safeStorage, name, base = 'default' }) {
  const checkedName = validateProfileName(name)
  if (!checkedName.valid) throw Object.assign(new Error(checkedName.reason), { field: 'name' })
  const store = await loadProfiles(userDataDir)
  const resolvedBase = assertKnownBase(base, store.blueprints)
  assertUniqueProfileName(store, checkedName.name)
  const slug = uniqueSlug(store.profiles, slugifyProfileName(checkedName.name))
  const quickAdmin = deriveQuickAdmin(checkedName.name, slug)
  const password = generateAdminPassword()
  const encrypted = encryptAdminPassword(safeStorage, password)
  const record = insertProfileRecord(store, {
    name: checkedName.name,
    base: resolvedBase,
    admin: quickAdmin,
    adminPasswordEncrypted: encrypted,
  })
  // insertProfileRecord derives its own slug; keep the slug used above.
  record.slug = slug
  await saveProfiles(userDataDir, store)
  return { profile: record, password, username: quickAdmin.username, email: quickAdmin.email }
}

// A cloud environment is only a record (name + link): no directory,
// no admin, no runtime. It opens in the system browser. The link must
// already have passed validation in the main process (trusted
// thinkiac.cloud host, or a fetched page that proves it is ThinkIac);
// this only re-checks the shape, so a bad record can never be stored.
export async function createCloudEnvironment({ userDataDir, name, url }) {
  const checkedName = validateProfileName(name)
  if (!checkedName.valid) throw Object.assign(new Error(checkedName.reason), { field: 'name' })
  const checkedUrl = validateCloudEnvironmentUrl(url)
  if (!checkedUrl.valid) throw Object.assign(new Error(checkedUrl.reason), { field: 'url' })
  const store = await loadProfiles(userDataDir)
  assertUniqueProfileName(store, checkedName.name)
  const record = {
    id: randomUUID(),
    slug: uniqueSlug(store.profiles, slugifyProfileName(checkedName.name)),
    name: checkedName.name,
    base: 'cloud',
    kind: 'cloud',
    cloudUrl: checkedUrl.url,
    createdAt: new Date().toISOString(),
    lastUsedAt: null,
    adminUsername: '',
    adminEmail: '',
    adminPasswordEncrypted: '',
  }
  store.profiles.push(record)
  await saveProfiles(userDataDir, store)
  return record
}

// Creates a profile record from an exported profile (issue #8). The
// encrypted admin password is copied as-is: it can only be decrypted on
// the machine/user that exported it (safeStorage), so an imported profile
// may need its admin password reset on a different machine.
export async function createProfileFromExport({ userDataDir, name, base = 'default', adminUsername, adminEmail, adminPasswordEncrypted }) {
  const checkedName = validateProfileName(name)
  if (!checkedName.valid) throw Object.assign(new Error(checkedName.reason), { field: 'name' })
  if (!PROFILE_BASES.includes(base)) {
    throw Object.assign(new Error(`Unknown profile base: ${base}.`), { field: 'base' })
  }
  const checkedUsername = validateUsername(adminUsername)
  if (!checkedUsername.valid) throw Object.assign(new Error(checkedUsername.reason), { field: 'username' })
  const checkedEmail = validateEmail(adminEmail)
  if (!checkedEmail.valid) throw Object.assign(new Error(checkedEmail.reason), { field: 'email' })
  if (!adminPasswordEncrypted) throw new Error('The export has no stored admin password.')
  const store = await loadProfiles(userDataDir)
  assertUniqueProfileName(store, checkedName.name)
  const record = insertProfileRecord(store, {
    name: checkedName.name,
    base,
    admin: { username: checkedUsername.username, email: checkedEmail.email },
    adminPasswordEncrypted,
  })
  await saveProfiles(userDataDir, store)
  return record
}

// Creates the record for a cloned profile (issue #8). The caller copies
// the profile directory with copyProfileContents().
export async function createCloneRecord({ userDataDir, source }) {
  if (!source) throw new Error('Source profile not found.')
  const store = await loadProfiles(userDataDir)
  const name = cloneDisplayName(source.name)
  assertUniqueProfileName(store, name)
  const record = insertProfileRecord(store, {
    name,
    base: source.base,
    admin: { username: source.adminUsername, email: source.adminEmail },
    adminPasswordEncrypted: source.adminPasswordEncrypted,
  })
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

// --- Blueprints (issue #7) -------------------------------------------------

export async function listBlueprints(userDataDir) {
  return (await loadProfiles(userDataDir)).blueprints
}

export async function saveBlueprint({ userDataDir, name, base = 'default', sourceProfileId = null }) {
  const checkedName = validateProfileName(name)
  if (!checkedName.valid) throw Object.assign(new Error(checkedName.reason), { field: 'name' })
  if (!PROFILE_BASES.includes(base)) {
    throw Object.assign(new Error(`Unknown profile base: ${base}.`), { field: 'base' })
  }
  const store = await loadProfiles(userDataDir)
  if (store.blueprints.some((item) => item.name.toLowerCase() === checkedName.name.toLowerCase())) {
    throw Object.assign(new Error(`A blueprint named "${checkedName.name}" already exists.`), { field: 'name' })
  }
  const blueprint = {
    id: randomUUID(),
    name: checkedName.name,
    base,
    createdAt: new Date().toISOString(),
    sourceProfileId,
  }
  store.blueprints.push(blueprint)
  await saveProfiles(userDataDir, store)
  return blueprint
}

export async function deleteBlueprint(userDataDir, id) {
  const store = await loadProfiles(userDataDir)
  const blueprint = store.blueprints.find((item) => item.id === id)
  if (!blueprint) return null
  store.blueprints = store.blueprints.filter((item) => item.id !== id)
  await saveProfiles(userDataDir, store)
  return blueprint
}

// --- Clone / export / import (issue #8) ------------------------------------
// Only the portable parts of a profile are copied: the manifest, the lock
// and the data directory. The installed runtime, the saved ports, the logs
// and the boot marker are NOT copied — the clone/import gets a fresh
// runtime install and fresh ports on its first boot, like a new profile.

const COPY_EXCLUDED = new Set(['runtime', 'port', 'mcp-port', 'runtime.log', 'runtime.log.1', '.thinkiac-booted'])

export async function copyProfileContents({ sourceRoot, destRoot }) {
  await mkdir(destRoot, { recursive: true })
  await cp(sourceRoot, destRoot, {
    recursive: true,
    filter: (source) => {
      const name = source.split(/[\\/]/).pop()
      return !COPY_EXCLUDED.has(name)
    },
  })
  return destRoot
}

export function buildExportMetadata(profile) {
  return {
    format: EXPORT_FORMAT,
    formatVersion: EXPORT_FORMAT_VERSION,
    name: profile.name,
    slug: profile.slug,
    base: profile.base,
    adminUsername: profile.adminUsername,
    adminEmail: profile.adminEmail,
    adminPasswordEncrypted: profile.adminPasswordEncrypted,
    exportedAt: new Date().toISOString(),
  }
}

export function validateExportMetadata(raw) {
  if (!raw || typeof raw !== 'object') return { valid: false, reason: 'This folder is not a ThinkIac environment export.' }
  if (raw.format !== EXPORT_FORMAT) return { valid: false, reason: 'This folder is not a ThinkIac environment export.' }
  if (raw.formatVersion !== EXPORT_FORMAT_VERSION) {
    return { valid: false, reason: `Unsupported profile export version: ${raw.formatVersion}.` }
  }
  const name = validateProfileName(raw.name)
  if (!name.valid) return { valid: false, reason: name.reason }
  if (!PROFILE_BASES.includes(raw.base)) return { valid: false, reason: `Unknown profile base: ${raw.base}.` }
  if (!raw.adminPasswordEncrypted) return { valid: false, reason: 'The export has no stored admin password.' }
  return { valid: true, metadata: raw }
}

export async function removeProfileDir(userDataDir, profile) {
  await rm(profileRootDir(userDataDir, profile), { recursive: true, force: true })
}

// Copies the base profile (default) from the installed runtime into the
// profile rootDir, with the manifest name replaced by the slug. The base
// files live in the installed runtime because ensureRuntime provides them
// (bundled with the app, or downloaded from ThinkIac/ThinkIac): the
// runtime ZIP itself does not ship profiles/default.json. The
// launcher resolves the lock by manifest path (profile.json ->
// profile.lock.json), so both files must sit side by side. Idempotent: if
// they already exist with the same content, they are reused; if the
// installed runtime's lock changed (a runtime update), the profile lock is
// updated — which changes the fingerprint and installs a new generation on
// the next boot, like a profile:update.
export async function ensureProfileManifest({ installedDir, rootDir, slug }) {
  const profileFile = join(rootDir, 'profile.json')
  const lockFile = join(rootDir, 'profile.lock.json')
  let manifest
  let lock
  try {
    manifest = JSON.parse(await readFile(join(installedDir, 'profiles', 'default.json'), 'utf8'))
    lock = await readFile(join(installedDir, 'profiles', 'default.lock.json'), 'utf8')
  } catch {
    throw new Error('The installed runtime does not include profiles/default.json; update the runtime.')
  }
  if (manifest?.version !== 1 || !manifest?.dependencies || typeof manifest.dependencies !== 'object') {
    throw new Error('The base profile manifest is invalid.')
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

