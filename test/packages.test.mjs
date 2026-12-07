import test from 'node:test'
import assert from 'node:assert/strict'
import {
  PROTECTED_PACKAGES,
  githubZipballUrl,
  installJobState,
  parseGitHubRepo,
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
