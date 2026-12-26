import fs from 'fs'
import os from 'os'
import path from 'path'

const LABEL = 'download.fedifazzy.feditracker'

const plistPath = () => path.join(os.homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`)

const xml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/**
 * «Запускать при входе» as a LaunchAgent. Electron's openAtLogin goes through
 * a login item, which macOS may quietly ignore for an app that is not
 * notarized; launchd starts whatever its plist names. AssociatedBundleIdentifiers
 * makes System Settings show it as FediTracker rather than as a bare path.
 */
export const loginItem = {
  isEnabled(): boolean {
    return fs.existsSync(plistPath())
  },

  set(enabled: boolean, executable: string): void {
    if (!enabled) {
      fs.rmSync(plistPath(), {force: true})
      return
    }
    fs.mkdirSync(path.dirname(plistPath()), {recursive: true})
    fs.writeFileSync(
      plistPath(),
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xml(executable)}</string>
  </array>
  <key>RunAtLoad</key>
  <true/>
  <key>ProcessType</key>
  <string>Interactive</string>
  <key>LimitLoadToSessionType</key>
  <string>Aqua</string>
  <key>AssociatedBundleIdentifiers</key>
  <array>
    <string>${LABEL}</string>
  </array>
</dict>
</plist>
`
    )
  },
}
