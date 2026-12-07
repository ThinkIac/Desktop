# ThinkIac Desktop

ThinkIac Desktop opens on the **dashboard**: Cloud as a fixed option at
the top and local profiles below — each profile is a complete local
environment (its own data, port, log and admin), based on the `default`
ThinkIac profile. Clicking a profile starts it (or opens it, if it is
already running); clicking Cloud opens the Cloud window. Closing a
content window goes back to the dashboard; closing the dashboard quits
the app.

## Local profiles, LocalWP-style

Like LocalWP manages WordPress sites, the Desktop manages local
ThinkIac profiles from the dashboard sidebar:

- **Start / Stop / Restart** — the detail pane of a running profile has
  Stop and Restart buttons. Stopping keeps the data, port and
  credentials; the next start reuses them. The main button reads
  "Start" when the profile is stopped and "Open" when it is running.
- **Profile detail** — the detail pane has Overview, Logs and Utilities
  sections: local URL (`http://127.0.0.1:<port>`, with Copy), installed
  runtime version, package count, profile data size, base, admin and
  last used. Utilities offers View logs, Open profile folder, Open in
  browser, Save as blueprint, Clone and Export.
- **One-click creation** — creating a profile only asks for a name (and
  a base). The admin is generated for you: username from the profile
  name, email `<name>@local.thinkiac` and a strong password that is
  shown once so it can be copied. It is stored with system encryption
  (`safeStorage`) — never in plain text. Tick "Set the admin manually"
  to enter a username, email and password (at least 12 characters)
  yourself. The admin is created on the profile's first boot, via
  `INITIAL_AUTH_*` (the `provisionInitialAdmin` in auth only creates
  one when no admin exists yet). The detail of each profile shows the
  primary user's email.
- **Blueprints** — "Save as blueprint" saves a profile as a template
  (name + base). Saved blueprints appear as bases when creating a
  profile, so a new profile can start from a blueprint in one click.
- **Clone / Import / Export** — Clone duplicates a stopped profile
  (new id, slug and port; the data and manifest are copied, the
  installed runtime is not — the clone installs it on first boot).
  Export writes a profile export folder (see below); Import reads one
  back and creates a new profile. Clone and export require the profile
  to be stopped first.
- **Runtime updates** — "Check for updates" compares the installed
  runtime version with the latest ThinkIac release. "Update runtime"
  (stopped profiles only) removes the installed runtime and installs
  the bundled — or latest available — runtime; the profile data is
  untouched.

## Profile export format

An export is a **folder, not a .zip**. The Desktop has no zip-creation
dependency (only `extract-zip`, which cannot create archives), so
exporting a profile writes a folder named `<slug>-export` containing:

- `thinkiac-profile.json` — export metadata (name, slug, base, admin
  username/email and the encrypted admin password),
- `profile.json` and `profile.lock.json` — the profile manifest and lock,
- `data/` — the profile data, including the Lógos databases.

The installed runtime, saved ports, logs and boot marker are not
exported. The admin password is exported only as its `safeStorage`
encrypted blob, so an import only works fully on the same machine and
user account that exported it; on another machine the admin password
may need to be reset after import.

The Windows x64 executable includes the local runtime ZIP, with
`node.exe` and its dependencies. On a profile's first start, the app
verifies the SHA-256 and extracts the ZIP into
`<userData>/profiles/<id>/runtime/<version>`, and the runtime installs
the profile generation (the ~52 packages) on first boot. Later starts
reuse that installation. The Lógos-managed databases live in
`<userData>/profiles/<id>/data/db`. The ZIP is the same for all
profiles; the "profile download" is its first boot.

The window bar lives **outside the content**: a 40px strip at the top
of the window (profile/mode selector with icon only, pin, minimize,
maximize, close) and the page starts below it. In fullscreen or in a
window narrower than 720px, the strip hides and the floating hub
appears inside the page, with a fade between the two. The shortcut
`Ctrl+Shift+L` (`⌘⇧L` on macOS) switches between Cloud and the last
local profile; `Ctrl+Shift+D` opens the dashboard. The previous mode
keeps its page and session while the app is open.

## Resetting the admin password

The dashboard has a "Reset password" button. It works only while the
profile runtime is running, and only if that runtime includes the
password change from ThinkIac/auth#1 (`POST /auth/change-password`).
The Desktop logs in with the stored admin credentials, calls
`POST /auth/change-password` with the stored password as the current
password and the new password (at least 12 characters), then updates
the stored copy with `safeStorage` so the next login uses the new one.

Changing the password revokes all of the user's sessions, including
the current one — log in again with the new password. If the profile
is not running, the button asks you to start it first; if the runtime
is too old to have the route, it says to update the runtime instead of
failing silently. The runtime side is generic, not Desktop-exclusive:
any authenticated client can call the same route, and the runtime
also exposes a `change-password` package command.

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

## Windows

The **Build Windows** workflow embeds a compatible release, verifies
the checksum and publishes `ThinkIac-<version>-win-x64.exe` as a
pre-release. On Windows x64, the same build can be run with:

```bash
npm ci
node scripts/prepare-runtime-bundle.mjs runtime-bundle
npm run build:win
```

