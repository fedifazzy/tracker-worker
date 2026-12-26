import {defineConfig} from 'vitest/config'

// The app's own, so that vitest does not walk up to the worker's config,
// whose packages are not installed here.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
  },
})
