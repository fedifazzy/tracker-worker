import fs from 'fs'
import path from 'path'

export type Settings = {
  /** Where new downloads go. Changing it leaves earlier ones where they are. */
  downloads: string
  /** The television films are played on, as the search found it. */
  tv: {name: string; location: string; udn: string} | null
}

/** A small JSON file next to the app's other state. */
export class SettingsStore {
  private current: Settings

  constructor(
    private readonly file: string,
    defaults: Settings
  ) {
    let stored: Partial<Settings> = {}
    try {
      stored = JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch {
      // first start
    }
    this.current = {...defaults, ...stored}
  }

  get(): Settings {
    return this.current
  }

  set(patch: Partial<Settings>): void {
    this.current = {...this.current, ...patch}
    fs.mkdirSync(path.dirname(this.file), {recursive: true})
    fs.writeFileSync(this.file, JSON.stringify(this.current, null, 2))
  }
}
