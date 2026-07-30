#!/usr/bin/env node
/**
 * Bundles src/ into the single dist/index.js file GitHub executes.
 *
 * The bundle is ESM because @actions/* v3 is ESM only. Some transitive
 * dependencies (undici) are still CommonJS and call require() at runtime, so
 * the banner re-creates require() from import.meta.url — without it esbuild
 * emits a stub that throws "Dynamic require of net is not supported".
 */
import process from 'node:process'
import { build } from 'esbuild'

const banner = [
  '// Bundled from src/ by scripts/build.mjs — do not edit. Run: npm run build',
  "import { createRequire as __createRequire } from 'node:module'",
  'const require = __createRequire(import.meta.url)',
].join('\n')

const result = await build({
  entryPoints: ['src/main.ts'],
  outfile: 'dist/index.js',
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'esm',
  legalComments: 'none',
  banner: { js: banner },
  logLevel: 'info',
  metafile: true,
})

const bytes = Object.values(result.metafile.outputs)[0]?.bytes ?? 0
process.stdout.write(`dist/index.js — ${(bytes / 1024).toFixed(0)} KB\n`)
