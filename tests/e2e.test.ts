import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { FakeNexus, FakeNexusOptions } from './helpers/fake-nexus.js'
import { startFakeNexus } from './helpers/fake-nexus.js'
import { runAction } from './helpers/run-action.js'

const TOKEN = 'deployer:s3cret'
const BASIC = `Basic ${Buffer.from(TOKEN, 'utf8').toString('base64')}`

let fixture: string
let nexus: FakeNexus

async function startWith(options: FakeNexusOptions): Promise<void> {
  await nexus.close()
  nexus = await startFakeNexus(options)
}

beforeEach(async () => {
  fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-push-fixture-'))
  await fs.mkdir(path.join(fixture, 'dist', 'lib'), { recursive: true })
  await fs.writeFile(path.join(fixture, 'dist', 'app.js'), 'console.log("app")\n')
  await fs.writeFile(path.join(fixture, 'dist', 'app.js.map'), '{"version":3}\n')
  await fs.writeFile(path.join(fixture, 'dist', 'lib', 'core.js'), 'core\n')
  await fs.writeFile(path.join(fixture, 'dist', 'lib', 'big.bin'), Buffer.alloc(64 * 1024, 7))

  nexus = await startFakeNexus({ expectedAuthorization: BASIC })
})

afterEach(async () => {
  await nexus.close()
  await fs.rm(fixture, { recursive: true, force: true })
})

const baseInputs = (): Record<string, string> => ({
  url: nexus.url,
  repository: nexus.repository,
  token: TOKEN,
  files: 'dist/**\n!**/*.map',
  'working-directory': fixture,
})

describe('the action end to end', () => {
  it('uploads every match, keeping the tree below the pattern root', async () => {
    const run = await runAction({ ...baseInputs(), destination: 'myapp/1.2.3' })

    expect(run.errors).toEqual([])
    expect(run.exitCode).toBe(0)
    expect([...nexus.assets.keys()].sort()).toEqual([
      'myapp/1.2.3/app.js',
      'myapp/1.2.3/lib/big.bin',
      'myapp/1.2.3/lib/core.js',
    ])
    expect(nexus.assets.get('myapp/1.2.3/app.js')?.toString()).toBe('console.log("app")\n')
    expect(nexus.assets.get('myapp/1.2.3/lib/big.bin')?.length).toBe(64 * 1024)
  })

  it('reports what it uploaded through the outputs', async () => {
    const run = await runAction({ ...baseInputs(), destination: 'myapp/1.2.3' })

    expect(run.outputs['count']).toBe('3')
    expect(run.outputs['skipped']).toBe('0')
    expect(run.outputs['base-url']).toBe(`${nexus.url}/repository/${nexus.repository}`)
    expect(run.outputs['paths']?.split('\n')).toEqual([
      'myapp/1.2.3/app.js',
      'myapp/1.2.3/lib/big.bin',
      'myapp/1.2.3/lib/core.js',
    ])
    expect(run.outputs['urls']?.split('\n')[0]).toBe(
      `${nexus.url}/repository/${nexus.repository}/myapp/1.2.3/app.js`,
    )
    expect(run.summary).toContain('myapp/1.2.3/app.js')
  })

  it('sends basic auth, a content type and a content length', async () => {
    await runAction({ ...baseInputs(), files: 'dist/app.js' })

    const put = nexus.requests.find((request) => request.method === 'PUT')
    expect(put?.authorization).toBe(BASIC)
    expect(put?.contentType).toBe('text/javascript')
    expect(put?.contentLength).toBe('19')
  })

  it('uploads a single file to the exact name given by filename', async () => {
    await runAction({
      ...baseInputs(),
      files: 'dist/app.js',
      destination: 'releases',
      filename: 'app-1.2.3.js',
    })

    expect([...nexus.assets.keys()]).toEqual(['releases/app-1.2.3.js'])
  })

  it('flattens the tree when asked', async () => {
    await runAction({ ...baseInputs(), flatten: 'true' })

    expect([...nexus.assets.keys()].sort()).toEqual(['app.js', 'big.bin', 'core.js'])
  })

  it('retries a 503 and still succeeds', async () => {
    nexus.failNextPuts('app.js', 2)
    const run = await runAction({ ...baseInputs(), files: 'dist/app.js', 'retry-delay': '0' })

    expect(run.exitCode).toBe(0)
    expect(run.warnings.join(' ')).toContain('Retrying')
    expect(nexus.assets.has('app.js')).toBe(true)
  })

  it('gives up after the configured retries', async () => {
    nexus.failNextPuts('app.js', 5)
    const run = await runAction({
      ...baseInputs(),
      files: 'dist/app.js',
      retries: '1',
      'retry-delay': '0',
    })

    expect(run.exitCode).toBe(1)
    expect(run.errors.join(' ')).toContain('503')
    expect(nexus.assets.has('app.js')).toBe(false)
  })

  it('skips assets that already exist', async () => {
    await runAction(baseInputs())
    nexus.requests.length = 0

    const run = await runAction({ ...baseInputs(), 'if-exists': 'skip' })

    expect(run.exitCode).toBe(0)
    expect(run.outputs['count']).toBe('0')
    expect(run.outputs['skipped']).toBe('3')
    expect(nexus.requests.some((request) => request.method === 'PUT')).toBe(false)
  })

  it('uploads nothing at all when if-exists is fail and one asset collides', async () => {
    await runAction({ ...baseInputs(), files: 'dist/app.js' })
    await fs.writeFile(path.join(fixture, 'dist', 'fresh.txt'), 'new\n')
    nexus.requests.length = 0

    const run = await runAction({ ...baseInputs(), 'if-exists': 'fail' })

    expect(run.exitCode).toBe(1)
    expect(run.errors.join(' ')).toContain('already exist')
    expect(nexus.requests.some((request) => request.method === 'PUT')).toBe(false)
    expect(nexus.assets.has('fresh.txt')).toBe(false)
  })

  it('changes nothing when dry-run is set', async () => {
    const run = await runAction({ ...baseInputs(), 'dry-run': 'true' })

    expect(run.exitCode).toBe(0)
    expect(nexus.assets.size).toBe(0)
    expect(nexus.requests.some((request) => request.method === 'PUT')).toBe(false)
    expect(run.outputs['count']).toBe('3')
    expect(run.summary).toContain('dry run')
  })

  it('explains a rejected credential without echoing it', async () => {
    const run = await runAction({ ...baseInputs(), token: 'deployer:hunter2' })

    expect(run.exitCode).toBe(1)
    expect(run.errors.join(' ')).toContain('401')
    expect(run.stdout).toContain('Check `token`')

    // ::add-mask:: is how the runner is told what to redact, so it is the only
    // line allowed to carry the secret. Nothing else may leak it.
    const masked = run.stdout
      .split('\n')
      .filter((line) => !line.startsWith('::add-mask::'))
      .join('\n')
    expect(run.stdout).toContain('::add-mask::deployer:hunter2')
    expect(masked).not.toContain('hunter2')
  })

  it('fails with a hint when nothing matches', async () => {
    const run = await runAction({ ...baseInputs(), files: 'dist/nothing-here/**' })

    expect(run.exitCode).toBe(1)
    expect(run.errors.join(' ')).toContain('No files matched')
  })

  it('only warns when nothing matches and fail-if-empty is off', async () => {
    const run = await runAction({
      ...baseInputs(),
      files: 'dist/nothing-here/**',
      'fail-if-empty': 'false',
    })

    expect(run.exitCode).toBe(0)
    expect(run.outputs['count']).toBe('0')
  })

  it('rejects filename when more than one file matches', async () => {
    const run = await runAction({ ...baseInputs(), filename: 'single.js' })

    expect(run.exitCode).toBe(1)
    expect(run.errors.join(' ')).toContain('renames a single upload')
  })

  it('fails when Nexus stores a different size than was sent', async () => {
    await startWith({ expectedAuthorization: BASIC, reportedSize: 1 })

    const run = await runAction({ ...baseInputs(), files: 'dist/app.js' })

    expect(run.exitCode).toBe(1)
    expect(run.errors.join(' ')).toContain('wrong size')
  })

  it('accepts a HEAD response without a content-length', async () => {
    await startWith({ expectedAuthorization: BASIC, omitContentLength: true })

    const run = await runAction({ ...baseInputs(), files: 'dist/app.js' })

    expect(run.exitCode).toBe(0)
  })

  it('does not verify when verification is turned off', async () => {
    await runAction({ ...baseInputs(), files: 'dist/app.js', verify: 'false' })

    expect(nexus.requests.filter((request) => request.method === 'HEAD')).toHaveLength(0)
  })

  it('percent-encodes paths that need it', async () => {
    await fs.writeFile(path.join(fixture, 'dist', 'my file (1).txt'), 'spaces\n')

    await runAction({ ...baseInputs(), files: 'dist/my file (1).txt', destination: 'a b' })

    expect(nexus.assets.has('a b/my file (1).txt')).toBe(true)
    expect(nexus.requests[0]?.path).toContain('a%20b/my%20file%20(1).txt')
  })
})
