// Puts the qBittorrent built by CI into the app and signs the result.
//
// ditto rather than a plain copy, because Qt's frameworks are full of symlinks
// and a copy that follows them breaks the frameworks and doubles their size.
//
// The signature is ad-hoc: it costs nothing, and on Apple Silicon nothing runs
// unsigned. --deep signs the nested code inside out, qBittorrent's frameworks
// first. electron-builder is told not to sign (identity: null), so nothing
// touches the bundle after this.
const {execFileSync} = require('child_process')
const fs = require('fs')
const path = require('path')
const {setUuid} = require('./macho-uuid')

exports.default = async function afterPack({appOutDir, packager}) {
  const source = path.join(__dirname, '..', 'resources', 'qbittorrent-nox.app')
  if (!fs.existsSync(source)) {
    throw new Error(`${source} is missing: the qbittorrent job of the workflow builds it`)
  }
  const app = path.join(appOutDir, `${packager.appInfo.productFilename}.app`)
  execFileSync('ditto', [source, path.join(app, 'Contents', 'Resources', 'qbittorrent-nox.app')], {stdio: 'inherit'})

  // Before the signature, which covers the executables' bytes.
  const appId = packager.appInfo.id || packager.config.appId
  const executables = [path.join('Contents', 'MacOS', packager.appInfo.productFilename)]
  const frameworks = path.join(app, 'Contents', 'Frameworks')
  for (const helper of fs.readdirSync(frameworks).filter((name) => name.endsWith('.app'))) {
    const macos = path.join('Contents', 'Frameworks', helper, 'Contents', 'MacOS')
    for (const binary of fs.readdirSync(path.join(app, macos))) executables.push(path.join(macos, binary))
  }
  for (const executable of executables) {
    const [uuid] = setUuid(path.join(app, executable), `${appId}/${executable}`)
    console.log(`  • ${executable}: UUID ${uuid}`)
  }

  execFileSync('xattr', ['-cr', app], {stdio: 'inherit'})
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], {stdio: 'inherit'})
  execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app], {stdio: 'inherit'})
}
