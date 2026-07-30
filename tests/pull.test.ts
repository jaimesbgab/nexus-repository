import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { FakeNexus, FakeNexusOptions } from './helpers/fake-nexus.js'
import { startFakeNexus } from './helpers/fake-nexus.js'
import { runAction } from './helpers/run-action.js'

const TOKEN = 'deployer:s3cret'
const BASIC = `Basic ${Buffer.from(TOKEN, 'utf8').toString('base64')}`

let output: string
let nexus: FakeNexus

/** Repository paths present on disk under the output directory, sorted. */
async function written(): Promise<string[]> {
  const found: string[] = []

  const walk = async (directory: string, base: string): Promise<void> => {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name)
      const relative = base === '' ? entry.name : `${base}/${entry.name}`
      if (entry.isDirectory()) await walk(absolute, relative)
      else found.push(relative)
    }
  }

  await walk(output, '')
  return found.sort()
}

async function seeded(options: FakeNexusOptions = {}): Promise<void> {
  if (nexus !== undefined) await nexus.close()
  nexus = await startFakeNexus({ expectedAuthorization: BASIC, ...options })

  nexus.seed('myapp/1.0.0/app.js', 'v1 app\n', '2026-01-01T00:00:00.000+00:00')
  nexus.seed('myapp/1.0.0/lib/core.js', 'v1 core\n', '2026-01-01T00:00:00.000+00:00')
  nexus.seed('myapp/1.0.0/app.js.map', '{"v":1}\n', '2026-01-01T00:00:00.000+00:00')
  nexus.seed('myapp/1.10.0/app.js', 'v110 app\n', '2026-03-01T00:00:00.000+00:00')
  nexus.seed('myapp/1.9.0/app.js', 'v19 app\n', '2026-02-01T00:00:00.000+00:00')
  nexus.seed('other/notes.txt', 'unrelated\n', '2026-04-01T00:00:00.000+00:00')
}

beforeEach(async () => {
  output = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-pull-'))
  await seeded()
})

afterEach(async () => {
  await nexus.close()
  await fs.rm(output, { recursive: true, force: true })
})

const baseInputs = (): Record<string, string> => ({
  mode: 'pull',
  url: nexus.url,
  repository: nexus.repository,
  token: TOKEN,
  destination: output,
})

describe('pulling from Nexus', () => {
  it('downloads a glob and keeps the tree below the pattern root', async () => {
    const run = await runAction({ ...baseInputs(), files: 'myapp/1.0.0/**' })

    expect(run.errors).toEqual([])
    expect(run.exitCode).toBe(0)
    expect(await written()).toEqual(['app.js', 'app.js.map', 'lib/core.js'])
    expect(await fs.readFile(path.join(output, 'app.js'), 'utf8')).toBe('v1 app\n')
  })

  it('applies exclusions', async () => {
    await runAction({ ...baseInputs(), files: 'myapp/1.0.0/**\n!**/*.map' })

    expect(await written()).toEqual(['app.js', 'lib/core.js'])
  })

  it('downloads an exact path without listing the repository', async () => {
    const run = await runAction({ ...baseInputs(), files: 'myapp/1.0.0/app.js' })

    expect(run.exitCode).toBe(0)
    expect(await written()).toEqual(['app.js'])
    expect(nexus.requests.some((request) => request.path.startsWith('/service/rest'))).toBe(false)
  })

  it('still works for exact paths when listing is forbidden', async () => {
    await seeded({ denyListing: true })

    const run = await runAction({ ...baseInputs(), files: 'myapp/1.0.0/app.js' })

    expect(run.exitCode).toBe(0)
    expect(await written()).toEqual(['app.js'])
  })

  it('explains that a wildcard needs browse rights', async () => {
    await seeded({ denyListing: true })

    const run = await runAction({ ...baseInputs(), files: 'myapp/**' })

    expect(run.exitCode).toBe(1)
    expect(run.errors.join(' ')).toContain('403')
    expect(run.stdout).toContain('browse')
  })

  it('filters by prefix alone, with no files pattern', async () => {
    await runAction({ ...baseInputs(), prefix: 'other' })

    expect(await written()).toEqual(['notes.txt'])
  })

  it('filters by regular expression', async () => {
    await runAction({ ...baseInputs(), prefix: 'myapp', match: '\\.map$' })

    expect(await written()).toEqual(['1.0.0/app.js.map'])
  })

  it('takes the newest version group with latest', async () => {
    const run = await runAction({ ...baseInputs(), prefix: 'myapp', latest: 'true' })

    expect(run.exitCode).toBe(0)
    expect(await written()).toEqual(['app.js'])
    expect(await fs.readFile(path.join(output, 'app.js'), 'utf8')).toBe('v110 app\n')
  })

  it('ignores upload order by default, so 1.10.0 beats a later-uploaded 1.9.0', async () => {
    nexus.seed('myapp/1.9.0/app.js', 'v19 app\n', '2026-12-01T00:00:00.000+00:00')

    await runAction({ ...baseInputs(), prefix: 'myapp', latest: 'true' })

    expect(await fs.readFile(path.join(output, 'app.js'), 'utf8')).toBe('v110 app\n')
  })

  it('follows the timestamp when latest-by is modified', async () => {
    nexus.seed('myapp/1.9.0/app.js', 'v19 app\n', '2026-12-01T00:00:00.000+00:00')

    await runAction({ ...baseInputs(), prefix: 'myapp', latest: 'true', 'latest-by': 'modified' })

    expect(await fs.readFile(path.join(output, 'app.js'), 'utf8')).toBe('v19 app\n')
  })

  it('downloads a whole version group, not just one file', async () => {
    nexus.seed('myapp/2.0.0/a.js', 'a\n', '2026-06-01T00:00:00.000+00:00')
    nexus.seed('myapp/2.0.0/b.js', 'b\n', '2026-06-01T00:00:00.000+00:00')

    await runAction({ ...baseInputs(), prefix: 'myapp', latest: 'true' })

    expect(await written()).toEqual(['a.js', 'b.js'])
  })

  it('flattens when asked', async () => {
    await runAction({ ...baseInputs(), files: 'myapp/1.0.0/**', flatten: 'true' })

    expect(await written()).toEqual(['app.js', 'app.js.map', 'core.js'])
  })

  it('renames a single download', async () => {
    await runAction({
      ...baseInputs(),
      prefix: 'myapp',
      latest: 'true',
      filename: 'app-latest.js',
    })

    expect(await written()).toEqual(['app-latest.js'])
  })

  it('reports what it downloaded through the outputs', async () => {
    const run = await runAction({ ...baseInputs(), files: 'myapp/1.0.0/app.js' })

    expect(run.outputs['count']).toBe('1')
    expect(run.outputs['paths']).toBe('myapp/1.0.0/app.js')
    expect(run.outputs['urls']).toBe(
      `${nexus.url}/repository/${nexus.repository}/myapp/1.0.0/app.js`,
    )
    expect(run.outputs['local-paths']).toBe(path.join(output, 'app.js'))
  })

  it('skips files already on disk', async () => {
    await runAction({ ...baseInputs(), files: 'myapp/1.0.0/**' })
    await fs.writeFile(path.join(output, 'app.js'), 'local edit\n')

    const run = await runAction({ ...baseInputs(), files: 'myapp/1.0.0/**', 'if-exists': 'skip' })

    expect(run.outputs['skipped']).toBe('3')
    expect(await fs.readFile(path.join(output, 'app.js'), 'utf8')).toBe('local edit\n')
  })

  it('downloads nothing at all when if-exists is fail and one file collides', async () => {
    await fs.writeFile(path.join(output, 'app.js'), 'local\n')

    const run = await runAction({ ...baseInputs(), files: 'myapp/1.0.0/**', 'if-exists': 'fail' })

    expect(run.exitCode).toBe(1)
    expect(run.errors.join(' ')).toContain('already exist locally')
    expect(await written()).toEqual(['app.js'])
  })

  it('writes nothing when dry-run is set', async () => {
    const run = await runAction({ ...baseInputs(), files: 'myapp/1.0.0/**', 'dry-run': 'true' })

    expect(run.exitCode).toBe(0)
    expect(await written()).toEqual([])
    expect(run.outputs['count']).toBe('3')
  })

  it('fails when an exact path is missing', async () => {
    const run = await runAction({ ...baseInputs(), files: 'myapp/1.0.0/absent.js' })

    expect(run.exitCode).toBe(1)
    expect(run.errors.join(' ')).toContain('Not in')
  })

  it('fails when nothing matches', async () => {
    const run = await runAction({ ...baseInputs(), files: 'nothing/**' })

    expect(run.exitCode).toBe(1)
    expect(run.errors.join(' ')).toContain('matched')
  })

  it('only warns when nothing matches and fail-if-empty is off', async () => {
    const run = await runAction({
      ...baseInputs(),
      files: 'nothing/**',
      'fail-if-empty': 'false',
    })

    expect(run.exitCode).toBe(0)
    expect(run.outputs['count']).toBe('0')
  })

  it('pages through a long listing', async () => {
    await seeded({ pageSize: 2 })

    await runAction({ ...baseInputs(), prefix: 'myapp' })

    expect(await written()).toEqual([
      '1.0.0/app.js',
      '1.0.0/app.js.map',
      '1.0.0/lib/core.js',
      '1.10.0/app.js',
      '1.9.0/app.js',
    ])
  })

  it('copes with a listing that reports no sizes or timestamps', async () => {
    await seeded({ sparseListing: true })

    const run = await runAction({ ...baseInputs(), files: 'myapp/1.0.0/app.js' })

    expect(run.exitCode).toBe(0)
    expect(await written()).toEqual(['app.js'])
  })

  it('leaves no .part file behind', async () => {
    await runAction({ ...baseInputs(), files: 'myapp/1.0.0/**' })

    expect((await written()).some((name) => name.endsWith('.part'))).toBe(false)
  })

  it('refuses a credential Nexus rejects', async () => {
    const run = await runAction({ ...baseInputs(), files: 'myapp/1.0.0/app.js', token: 'a:b' })

    expect(run.exitCode).toBe(1)
    expect(run.errors.join(' ')).toContain('401')
  })

  it('needs something to select', async () => {
    const run = await runAction({ ...baseInputs() })

    expect(run.exitCode).toBe(1)
    expect(run.errors.join(' ')).toContain('Nothing to download')
  })
})
