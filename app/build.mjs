// The app in four files: the main process, the preload and page of its
// window, and the worker, which is the same code as in Docker. Electron itself
// comes from the app, never from a bundle.
import {build} from 'esbuild'

const node = {bundle: true, platform: 'node', format: 'cjs', target: 'node22', external: ['electron'], logLevel: 'info'}

await Promise.all([
  build({...node, entryPoints: ['src/main.ts'], outfile: 'dist/main.js'}),
  build({...node, entryPoints: ['src/preload.ts'], outfile: 'dist/preload.js'}),
  // Without whitespace, which also drops the comments of the worker's sources:
  // nothing in the app is to be in any language but English.
  build({...node, entryPoints: ['../src/index.ts'], outfile: 'dist/worker.js', minifyWhitespace: true}),
  build({bundle: true, platform: 'browser', format: 'iife', target: 'chrome120', entryPoints: ['src/renderer.ts'], outfile: 'dist/renderer.js', logLevel: 'info'}),
])
