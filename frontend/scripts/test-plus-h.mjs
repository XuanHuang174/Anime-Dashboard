// Run only against local Vite servers. Do not inherit .env or the dev API proxy.
import { build, createServer, preview } from 'vite'
import react from '@vitejs/plugin-react'

const local = port => ({ host: '127.0.0.1', port, strictPort: true })
const config = () => ({
  envFile: false,
  configFile: false,
  plugins: [react()],
  logLevel: 'warn',
  cacheDir: '../.tools/plus-h/vite',
  build: { outDir: '../.tools/plus-h/site', emptyOutDir: false },
  preview: local(5194),
  server: local(5198),
})

process.env.VITE_API_BASE_URL = process.env.PUBLIC_HOME_TEST_URL = 'http://127.0.0.1:5194'
await build(config())
const site = await preview(config())
try {
  await import('./test-feedback-layout.mjs')
  await import('./test-public-home-a1.mjs')
} finally {
  site.httpServer.close()
}

process.env.VITE_API_BASE_URL = process.env.JOURNAL_RETURN_TEST_URL = 'http://127.0.0.1:5198'
const fixtures = await createServer(config())
try {
  await fixtures.listen()
  await import('./test-header-personal.mjs')
  await import('./test-journal-exploration-return.mjs')
} finally {
  await fixtures.close()
}
