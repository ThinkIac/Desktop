# ThinkIac Desktop

ThinkIac Desktop opens on the **dashboard**: one list of
**environments** — the fixed Cloud entry plus every local and cloud
environment you create. A local environment is a complete local
ThinkIac (its own data, port, log and admin), based on the `default`
ThinkIac profile; a cloud environment is a link to a ThinkIac page,
opened in its own window, with the header. Clicking a local environment starts it (or
opens it, if it is already running); clicking Cloud opens the Cloud
window. Closing a content window goes back to the dashboard; closing
the dashboard quits the app.

The dashboard uses the **Black & White** theme: a subtle monochrome
dark theme, clean surfaces told apart by tone (no visible borders),
Lucide icons, Ubuntu / Ubuntu Mono at 14px.

## Local environments, LocalWP-style

Like LocalWP manages WordPress sites, the Desktop manages local
ThinkIac environments from the dashboard sidebar:

- **Start / Stop / Restart** — the detail pane of a running
  environment has Stop and Restart buttons. Stopping keeps the data,
  port and credentials; the next start reuses them. The main button
  reads "Start" when the environment is stopped and "Open" when it is
  running. Starting shows live progress in the dashboard (the first
  start installs the runtime and can take a few minutes); if starting
  fails, the dashboard shows the real error and the log path instead
  of failing silently.
- **Environment detail** — the detail pane has an Overview section:
  local URL (`http://127.0.0.1:<port>`, with Copy and Open in
  browser), installed runtime version, package count, environment data
  size, base, admin and last used. The actions row offers Start/Open,
  Stop/Restart, Delete, Logs and Workspace (the environment folder),
  plus a "···" menu with Save as blueprint, Clone and Export. If Start
  fails, the error appears below the actions, next to the live start
  progress. A Packages section (see below) manages the environment's
  packages, like ThinkIac/pkgmgr.
- **One-click creation** — creating a local environment only asks for
  a name (and a base). The admin is generated for you: username from
  the environment name, email `<name>@local.thinkiac` and a strong
  password that is shown once so it can be copied. It is stored with
  system encryption (`safeStorage`) — never in plain text. Tick "Set
  the admin manually" to enter a username, email and password (at
  least 12 characters) yourself. The admin is created on the
  environment's first boot, via `INITIAL_AUTH_*` (the
  `provisionInitialAdmin` in auth only creates one when no admin
  exists yet). The detail of each environment shows the primary
  user's email.
- **Blueprints** — "Save as blueprint" saves an environment as a
  template (name + base). Saved blueprints appear as bases when
  creating an environment, so a new environment can start from a
  blueprint in one click.
- **Clone / Import / Export** — Clone duplicates a stopped
  environment (new id, slug and port; the data and manifest are
  copied, the installed runtime is not — the clone installs it on
  first boot). Export writes an environment export folder (see
  below); Import reads one back and creates a new environment — the
  flat "+" button right of "Create". Clone and export
  require the environment to be stopped first. Deleting an
  environment is fast: the record is removed and the list refreshes
  immediately, while the data directory is deleted in the background.
- **Runtime updates** — "Check for updates" compares the installed
  runtime version with the latest ThinkIac release. "Update runtime"
  (stopped environments only) removes the installed runtime and
  installs the bundled — or latest available — runtime; the
  environment data is untouched.

## Cloud environments

Tick "Cloud environment" in the create form to create a cloud
environment: a name and a link (prefilled with
`https://thinkiac.cloud/view/auth`). The link is validated so it
cannot be any arbitrary page: a `thinkiac.cloud` host (including
subdomains) is trusted as-is; any other host must serve a page whose
title or metadata names ThinkIac, checked with a short fetch in the
main process. A link that fails the check is rejected with a clear
error. Cloud environments open in their own window, with the header,
like the fixed Cloud — never in the system browser.


## Packages

Each running local environment has a **Packages** section in its
detail pane, managed the way ThinkIac/pkgmgr manages the runtime's
own packages (`packages/pkgmgr` in the ThinkIac workspace):

- **List** — every package in `packages/` (active) and
  `.disabled-packages/` (disabled), with name, description, version
  and status, plus a search box. Each row shows the package icon from
  its `package.json` — the `icon` image file first, then its
  `iconPreset` Lucide icon, then the first letter of the name — the
  same order the ThinkIac shell menu uses. The list is paginated, 10
  packages per page, and search filters first, then paginates.
  Core packages (`shell`, `auth`,
  `agent`, `pkgmgr`, `ui-dialogs`) are protected: they cannot be
  disabled or removed, because the runtime depends on them.
- **Enable / Disable** — disable moves a package to
  `.disabled-packages/` with its version history; enable restores it
  (a version is picked automatically when several are archived).
- **Remove** — only disabled packages can be removed, so removal is
  a two-step action: disable first, then remove.
- **Install ZIP** — pick a `.zip` archive; it is uploaded to the
  environment runtime's pkgmgr install endpoint, which validates the
  manifest (the installed name comes from `package.json`, never from
  the file name), extracts it into staging and renames it into place.
  If the package already exists in another version, the dashboard
  asks which version to keep.
- **Install from GitHub** — enter `owner/repo` or a github.com link.
  The runtime exposes no GitHub install route (pkgmgr's git install
  endpoint is intentionally not registered), so the Desktop downloads
  the repository zipball of its default branch and feeds it to the
  same zip install above — same validation, staging and
  version-choice flow.

New installs land **disabled**: code never gains runtime access
merely by being downloaded — enable it after reviewing the package.
Package management needs the environment running (it talks to the
runtime's `/pkgmgr/*` routes with the stored admin credentials); on
a runtime too old to have pkgmgr, the section says to update the
runtime instead of failing silently.

## Environment export format

An export is a **folder, not a .zip**. The Desktop has no zip-creation
dependency (only `extract-zip`, which cannot create archives), so
exporting an environment writes a folder named `<slug>-export`
containing:

- `thinkiac-profile.json` — export metadata (name, slug, base, admin
  username/email and the encrypted admin password),
- `profile.json` and `profile.lock.json` — the environment manifest
  and lock,
- `data/` — the environment data, including the Lógos databases.

The installed runtime, saved ports, logs and boot marker are not
exported. The admin password is exported only as its `safeStorage`
encrypted blob, so an import only works fully on the same machine and
user account that exported it; on another machine the admin password
may need to be reset after import.

The Windows x64 executable includes the local runtime ZIP, with
`node.exe` and its dependencies. On an environment's first start, the
app verifies the SHA-256 and extracts the ZIP into
`<userData>/profiles/<id>/runtime/<version>`, and the runtime installs
the profile generation (the ~52 packages) on first boot. Later starts
reuse that installation. The Lógos-managed databases live in
`<userData>/profiles/<id>/data/db`. The ZIP is the same for all
environments; the "profile download" is its first boot.

The runtime ZIP does not ship the base profile files
(`profiles/default.json` + `default.lock.json`): the release it was
built from predates the `profiles/` directory in ThinkIac/ThinkIac,
and the runtime installer reads the manifest from a file the caller
supplies. The Desktop therefore provides them: the build bundle
(`scripts/prepare-runtime-bundle.mjs`) carries them, and
`ensureRuntime` also repairs an installed runtime that lacks them —
first from the bundle, otherwise by downloading them from the
ThinkIac profile distribution. That is what made Start fail with
"The installed runtime does not include profiles/default.json" on
fresh installs before this fix.

The window bar lives **outside the content**: a 40px strip at the top
of the window (environment/mode selector with icon only, pin,
minimize, maximize, close) and the page starts below it. In fullscreen
or in a window narrower than 720px, the strip hides and the floating
hub appears inside the page, with a fade between the two. The shortcut
`Ctrl+Shift+L` (`⌘⇧L` on macOS) switches between Cloud and the last
local environment; `Ctrl+Shift+D` opens the dashboard. The previous
mode keeps its page and session while the app is open.

## Resetting the admin password

The admin row in the Overview section has a "Reset password" button
next to the admin username and email. It works only while the
environment runtime is running, and only if that runtime includes the
password change from ThinkIac/auth#1 (`POST /auth/change-password`).
The Desktop logs in with the stored admin credentials, calls
`POST /auth/change-password` with the stored password as the current
password and the new password (at least 12 characters), then updates
the stored copy with `safeStorage` so the next login uses the new one.

Changing the password revokes all of the user's sessions, including
the current one — log in again with the new password. If the
environment is not running, the button asks you to start it first; if
the runtime is too old to have the route, it says to update the
runtime instead of failing silently. The runtime side is generic, not
Desktop-exclusive: any authenticated client can call the same route,
and the runtime also exposes a `change-password` package command.

## Integration with views

The preload provides `window.thinkiacDesktop.mode` and
`window.switchMode(mode?)` for the main page of an authorized ThinkIac
origin. Use `'local'` or `'cloud'` to request an explicit destination.
Without an argument, the function switches mode. The return is a
promise that resolves to `true` when the destination is active and
`false` when the switch fails or the request is refused.

In a Svelte view rendered by Lógos, detect the bridge in `onMount` and
call the action in the button handler:

```svelte
<script>
  import { onMount } from 'svelte';
  let canOpenLocal = false;

  onMount(() => {
    canOpenLocal = window.thinkiacDesktop?.mode === 'cloud'
      && typeof window.switchMode === 'function';
  });
</script>

{#if canOpenLocal}
  <button on:click={() => window.switchMode?.('local')}>Open local mode</button>
{/if}
```

## Development

```bash
npm ci
npm start
```

In development on Windows x64, Electron reuses a validated
installation or downloads a compatible release. To use an already
started development runtime, point `THINKIAC_DESKTOP_LOCAL_URL` at its
HTTP origin on `127.0.0.1` with an explicit port. It must answer
`GET /__ready`.

Check the code without starting Electron:

```bash
npm test
npm run check
```


## Updating the app

The app updates itself — this is separate from **Update runtime**, which
updates the profile runtime of one environment.

- On launch the app checks GitHub for a newer release (about 30 seconds
  after start). The sidebar footer shows the installed version
  (`App v1.0.0-ci.13`) and the result of the check.
- When an update is available the footer shows the new version and a
  **Download** button. Nothing downloads until you click it.
- While downloading, the footer shows a progress bar. When the download
  finishes, click **Update and restart**: the app closes, the portable
  `.exe` is replaced, and the app reopens on the new version.

The **Build Windows** workflow publishes `dist/latest.yml` next to the
`.exe` in every prerelease — that manifest is how the updater discovers
new versions. In development (`npm start`) the footer reports that
self-update is only available in the installed app.

## Windows

The **Build Windows** workflow embeds a compatible release, verifies
the checksum and publishes `ThinkIac-<version>-win-x64.exe` as a
pre-release, together with `latest.yml` (the update manifest the
installed app reads to find new versions). On Windows x64, the same
build can be run with:

```bash
npm ci
node scripts/prepare-runtime-bundle.mjs runtime-bundle
npm run build:win
```
