// One file for the main process. Electron itself comes from the app, never from the bundle.
import {build} from 'esbuild'

await build({
  entryPoints: ['src/main.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
  outfile: 'dist/main.js',
  logLevel: 'info',
})
