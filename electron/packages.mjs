// Per-environment package management, modeled on ThinkIac/pkgmgr
// (packages/pkgmgr in the ThinkIac runtime workspace, v1.1.3).
//
// What pkgmgr does, and what the Desktop reuses — verified against the
// live workspace on 2026-12-07:
// - `listPackages` lists active packages in packages/ and disabled ones
//   in .disabled-packages/ (only folders with a package.json). The
//   installed name always comes from the manifest's "name" field, never
//   from user input.
// - Two install paths converge on the same contract: Git (clone the
//   default branch into staging) and Zip (extract an uploaded archive
//   into staging). Both validate the manifest, check for collisions,
//   and rename staging into place atomically.
// - Disable moves packages/<name> to .disabled-packages/ with version
//   history; enable restores it; remove only deletes disabled packages
//   (a two-step action: disable first, then remove).
// - New installs land DISABLED: third-party code never gains runtime
//   access merely by being downloaded — the user enables it after
//   reviewing the package.
// - The bootstrap closure (shell, auth, agent, pkgmgr, ui-dialogs)
//   cannot be disabled or removed.
//
// The Desktop talks to a running environment runtime over HTTP, at the
// same routes pkgmgr registers (mounted at /pkgmgr):
//   GET    /pkgmgr/packages
//   POST   /pkgmgr/packages/:name/enable
//   POST   /pkgmgr/packages/:name/disable
//   DELETE /pkgmgr/disabled/:name
//   POST   /pkgmgr/install/zip            (multipart upload, returns a job)
//   POST   /pkgmgr/install/zip/:id/choice (installed | uploaded | cancel)
//   GET    /pkgmgr/jobs/:id               (poll the install job)
//
// One runtime-side gap, stated plainly: pkgmgr's Git install route
// (routerInstallFromGit) is intentionally NOT registered, and the
// catalog-based install helper is not exposed as a tool either — so
// there is no HTTP route that clones a GitHub repo inside the runtime.
// For GitHub installs the Desktop downloads the repository as a ZIP
// (codeload.github.com zipball of the default branch) and feeds it to
// pkgmgr's zip install, reusing its validation, staging, atomic rename
// and version-choice flow instead of writing into packages/ itself.

export const PKGMGR_BASE = '/pkgmgr'

// Packages the runtime depends on: pkgmgr refuses to disable or remove
// them, and the Desktop never offers the actions for them.
export const PROTECTED_PACKAGES = new Set(['shell', 'auth', 'agent', 'pkgmgr', 'ui-dialogs'])

// Parse a GitHub repository reference into { owner, repo }, or
// { error } when it is not one. Accepted shapes:
//   owner/repo
//   https://github.com/owner/repo[.git]
//   git@github.com:owner/repo[.git]
export function parseGitHubRepo(raw) {
  const input = String(raw || '').trim()
  if (!input) return { error: 'Enter a repository, e.g. ThinkIac/pkgmgr.' }
  let path = input
  const https = /^https:\/\/github\.com\/(.+)$/i.exec(input)
  if (https) path = https[1]
  const ssh = /^git@github\.com:(.+)$/i.exec(input)
  if (ssh) path = ssh[1]
  path = path.replace(/\.git$/i, '').replace(/\/+$/, '')
  const parts = path.split('/').filter(Boolean)
  if (parts.length !== 2) {
    return { error: 'Enter a repository as "owner/repo" or a github.com link to one.' }
  }
  const [owner, repo] = parts
  const valid = (value) => /^[a-zA-Z0-9]([a-zA-Z0-9._-]*[a-zA-Z0-9])?$/.test(value) && !value.includes('..')
  if (!valid(owner) || !valid(repo)) {
    return { error: `"${owner}/${repo}" is not a valid GitHub repository name.` }
  }
  return { owner, repo }
}

// Download URL for a repository archive: the zipball of a branch.
export function githubZipballUrl({ owner, repo, branch }) {
  return `https://codeload.github.com/${owner}/${repo}/zip/refs/heads/${encodeURIComponent(branch)}`
}

// Normalize a pkgmgr install job into one of four states. A job that
// needs the user to choose between the installed and the uploaded
// version reports status 'choice' and carries job.conflict.
export function installJobState(job) {
  if (!job || typeof job !== 'object') return 'error'
  if (job.status === 'done') return 'done'
  if (job.status === 'error') return 'error'
  if (job.status === 'choice') return 'choice'
  return 'running'
}

// Packages sorted by name, active first — the order pkgmgr lists them.
export function sortPackages(packages) {
  return [...(packages || [])].sort((a, b) => {
    if (a.status !== b.status) return a.status === 'active' ? -1 : 1
    return String(a.name || '').localeCompare(String(b.name || ''))
  })
}
