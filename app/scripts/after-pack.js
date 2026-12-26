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

exports.default = async function afterPack({appOutDir, packager}) {
  const source = path.join(__dirname, '..', 'resources', 'qbittorrent-nox.app')
  if (!fs.existsSync(source)) {
    throw new Error(`${source} is missing: the qbittorrent job of the workflow builds it`)
  }
  const app = path.join(appOutDir, `${packager.appInfo.productFilename}.app`)
  execFileSync('ditto', [source, path.join(app, 'Contents', 'Resources', 'qbittorrent-nox.app')], {stdio: 'inherit'})

  execFileSync('xattr', ['-cr', app], {stdio: 'inherit'})
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], {stdio: 'inherit'})
  execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app], {stdio: 'inherit'})
}
