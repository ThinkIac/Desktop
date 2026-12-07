import test from 'node:test'
import assert from 'node:assert/strict'
import {
  PACKAGES_PAGE_SIZE,
  PROTECTED_PACKAGES,
  filterPackages,
  githubZipballUrl,
  installJobState,
  packageInitial,
  paginatePackages,
  parseGitHubRepo,
  resolveIconPreset,
  resolvePackageIcon,
  sortPackages,
} from '../electron/packages.mjs'

test('parseGitHubRepo accepts owner/repo, https links and ssh links', () => {
  assert.deepEqual(parseGitHubRepo('ThinkIac/pkgmgr'), { owner: 'ThinkIac', repo: 'pkgmgr' })
  assert.deepEqual(parseGitHubRepo('https://github.com/ThinkIac/pkgmgr'), { owner: 'ThinkIac', repo: 'pkgmgr' })
  assert.deepEqual(parseGitHubRepo('https://github.com/ThinkIac/pkgmgr.git'), { owner: 'ThinkIac', repo: 'pkgmgr' })
  assert.deepEqual(parseGitHubRepo('https://github.com/ThinkIac/pkgmgr/'), { owner: 'ThinkIac', repo: 'pkgmgr' })
  assert.deepEqual(parseGitHubRepo('git@github.com:ThinkIac/pkgmgr.git'), { owner: 'ThinkIac', repo: 'pkgmgr' })
  assert.ok(parseGitHubRepo('  thinkiac-schedule  ').error)
})

test('parseGitHubRepo rejects anything that is not one repository', () => {
  assert.equal(parseGitHubRepo('').error, 'Enter a repository, e.g. ThinkIac/pkgmgr.')
  assert.ok(parseGitHubRepo('pkgmgr').error)
  assert.ok(parseGitHubRepo('a/b/c').error)
  assert.ok(parseGitHubRepo('https://example.com/owner/repo').error)
  assert.ok(parseGitHubRepo('https://github.com/owner').error)
  assert.ok(parseGitHubRepo('owner/repo with spaces').error)
  assert.ok(parseGitHubRepo('owner/repo..x').error)
})

test('githubZipballUrl points at the codeload archive of a branch', () => {
  assert.equal(
    githubZipballUrl({ owner: 'ThinkIac', repo: 'pkgmgr', branch: 'main' }),
    'https://codeload.github.com/ThinkIac/pkgmgr/zip/refs/heads/main',
  )
})

test('installJobState normalizes pkgmgr job statuses', () => {
  assert.equal(installJobState({ status: 'done' }), 'done')
  assert.equal(installJobState({ status: 'error' }), 'error')
  assert.equal(installJobState({ status: 'choice' }), 'choice')
  assert.equal(installJobState({ status: 'running' }), 'running')
  assert.equal(installJobState(null), 'error')
  assert.equal(installJobState({}), 'running')
})

test('sortPackages lists active packages first, then by name', () => {
  const sorted = sortPackages([
    { name: 'zebra', status: 'disabled' },
    { name: 'beta', status: 'active' },
    { name: 'alpha', status: 'active' },
  ])
  assert.deepEqual(sorted.map((pkg) => pkg.name), ['alpha', 'beta', 'zebra'])
})

test('the bootstrap closure is protected from disable and remove', () => {
  for (const name of ['shell', 'auth', 'agent', 'pkgmgr', 'ui-dialogs']) {
    assert.equal(PROTECTED_PACKAGES.has(name), true)
  }
  assert.equal(PROTECTED_PACKAGES.has('pkgmgr-extra'), false)
})

test('packageInitial uses the first letter of the manifest name, uppercased', () => {
  assert.equal(packageInitial({ manifestName: 'minimous', name: 'minimous' }), 'M')
  assert.equal(packageInitial({ name: 'pkgmgr' }), 'P')
  assert.equal(packageInitial({}), '?')
})

test('resolveIconPreset accepts only the lucide pack and known names', () => {
  assert.equal(resolveIconPreset({ pack: 'lucide', name: 'Terminal' }), 'terminal')
  assert.equal(resolveIconPreset({ provider: 'lucide', icon: 'ToyBrick' }), 'package')
  assert.equal(resolveIconPreset({ pack: 'lucide', name: 'Nope' }), null)
  assert.equal(resolveIconPreset({ pack: 'other', name: 'Terminal' }), null)
  assert.equal(resolveIconPreset(null), null)
})

test('resolvePackageIcon prefers the image, then the preset, then the initial', () => {
  assert.deepEqual(
    resolvePackageIcon({ name: 'a', icon: 'data:image/svg+xml;base64,AAA' }),
    { type: 'image', src: 'data:image/svg+xml;base64,AAA' },
  )
  assert.deepEqual(
    resolvePackageIcon({ name: 'a', iconPreset: { pack: 'lucide', name: 'Terminal' } }),
    { type: 'preset', icon: 'terminal' },
  )
  assert.deepEqual(resolvePackageIcon({ name: 'beta' }), { type: 'initial', initial: 'B' })
  // A non-data URL is never trusted as an image source.
  assert.equal(resolvePackageIcon({ name: 'a', icon: 'https://example.com/icon.png' }).type, 'initial')
})

test('filterPackages matches name, description and manifest name', () => {
  const pkgs = [
    { name: 'alpha', description: 'First', manifestName: 'alpha' },
    { name: 'beta', description: 'Second', manifestName: 'beta' },
  ]
  assert.deepEqual(filterPackages(pkgs, '').map((pkg) => pkg.name), ['alpha', 'beta'])
  assert.deepEqual(filterPackages(pkgs, 'second').map((pkg) => pkg.name), ['beta'])
  assert.deepEqual(filterPackages(pkgs, 'ALPHA').map((pkg) => pkg.name), ['alpha'])
})

test('paginatePackages slices 10 per page and clamps the page', () => {
  const pkgs = Array.from({ length: 25 }, (_, i) => ({ name: `pkg-${i + 1}` }))
  const first = paginatePackages(pkgs, 1)
  assert.equal(first.pageCount, 3)
  assert.equal(first.items.length, 10)
  assert.equal(first.start, 1)
  assert.equal(first.end, 10)
  const last = paginatePackages(pkgs, 3)
  assert.equal(last.items.length, 5)
  assert.equal(last.start, 21)
  assert.equal(last.end, 25)
  assert.equal(paginatePackages(pkgs, 99).page, 3)
  assert.equal(paginatePackages(pkgs, 0).page, 1)
  assert.equal(paginatePackages([], 1).total, 0)
  assert.equal(PACKAGES_PAGE_SIZE, 10)
})
