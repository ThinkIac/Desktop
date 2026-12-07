import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  download,
  downloadBaseProfileFiles,
  latestRuntimeRelease,
  sha256,
  validateBaseProfileFiles,
} from '../electron/runtime-manager.mjs'

const output = process.argv[2]
if (!output) throw new Error('Provide the bundle output directory.')
const { manifest, runtime, archiveUrl } = await latestRuntimeRelease(console.log)
await mkdir(output, { recursive: true })
const archive = join(output, runtime.platform.asset)
await download(archiveUrl, archive)
if ((await sha256(archive)).toLowerCase() !== runtime.platform.sha256.toLowerCase()) {
  throw new Error('The runtime SHA-256 check failed.')
}
await writeFile(join(output, 'runtime-manifest.json'), JSON.stringify(manifest, null, 2))
// The runtime ZIP does not ship profiles/default.json: the release it was
// built from predates the profiles/ directory, and the runtime installer
// reads the manifest from a file the caller supplies. The bundle
// therefore carries the base profile files too, so a fresh install can
// start a local environment without a separate download.
const { manifestText, lockText } = await downloadBaseProfileFiles()
validateBaseProfileFiles(manifestText, lockText)
await mkdir(join(output, 'profiles'), { recursive: true })
await writeFile(join(output, 'profiles', 'default.json'), manifestText)
await writeFile(join(output, 'profiles', 'default.lock.json'), lockText)
