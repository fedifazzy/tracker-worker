import {defineConfig} from 'vitest/config'

export default defineConfig({
  test: {
    // The server's address has a default now, and that default is production.
    // The tests mock every request, and this makes sure one that slipped
    // through goes nowhere.
    env: {
      TRACKER_API_URL: 'http://127.0.0.1:1/test',
    },
    // The macOS app has its own packages and its own tests.
    exclude: ['**/node_modules/**', 'app/**'],
  },
})
