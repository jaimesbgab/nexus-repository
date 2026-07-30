import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ActionError } from '../src/errors.js'
import type { Asset } from '../src/files.js'
import { collectAssets, commonDirectory, parsePatterns } from '../src/files.js'

let fixture: string

async function write(relativePath: string, content = 'x'): Promise<void> {
  const target = path.join(fixture, relativePath)
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.writeFile(target, content)
}

const collect = async (
  patterns: string,
  overrides: Partial<Parameters<typeof collectAssets>[0]> = {},
): Promise<Asset[]> =>
  collectAssets({
    patterns,
    workingDirectory: fixture,
    stripPrefix: '',
    flatten: false,
    ...overrides,
  })

const relativePaths = async (patterns: string, overrides = {}): Promise<string[]> =>
  (await collect(patterns, overrides)).map((asset) => asset.relativePath)

beforeEach(async () => {
  fixture = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-push-files-'))
})

afterEach(async () => {
  await fs.rm(fixture, { recursive: true, force: true })
})

describe('parsePatterns', () => {
  it('drops blank lines and comments', () => {
    expect(parsePatterns('dist/**\n\n  # a comment\n  !**/*.map  \n')).toEqual([
      'dist/**',
      '!**/*.map',
    ])
  })
})

describe('commonDirectory', () => {
  it('returns the deepest shared directory', () => {
    const parts = (...segments: string[]): string => segments.join(path.sep)
    expect(commonDirectory([parts('', 'a', 'b', 'c'), parts('', 'a', 'b', 'd')])).toBe(
      parts('', 'a', 'b'),
    )
  })

  it('returns the single input unchanged', () => {
    expect(commonDirectory([path.join(path.sep, 'a', 'b')])).toBe(path.join(path.sep, 'a', 'b'))
  })

  it('falls back to the root when nothing is shared', () => {
    expect(commonDirectory([path.join(path.sep, 'a'), path.join(path.sep, 'b')])).toBe(path.sep)
  })

  it('handles an empty list', () => {
    expect(commonDirectory([])).toBe('')
  })
})

describe('collectAssets', () => {
  it('makes paths relative to the pattern root, not the working directory', async () => {
    await write('dist/app.js')
    await write('dist/lib/core.js')

    expect(await relativePaths('dist/**')).toEqual(['app.js', 'lib/core.js'])
  })

  it('uploads a named file by its base name', async () => {
    await write('dist/app.js')

    expect(await relativePaths('dist/app.js')).toEqual(['app.js'])
  })

  it('expands a directory recursively', async () => {
    await write('dist/app.js')
    await write('dist/lib/core.js')

    expect(await relativePaths('dist')).toEqual(['app.js', 'lib/core.js'])
  })

  it('applies exclusions', async () => {
    await write('dist/app.js')
    await write('dist/app.js.map')
    await write('dist/lib/core.js.map')

    expect(await relativePaths('dist/**\n!**/*.map')).toEqual(['app.js'])
  })

  it('keeps the shared root when several patterns are given', async () => {
    await write('dist/app.js')
    await write('build/out.txt')

    expect(await relativePaths('dist/**\nbuild/**')).toEqual(['build/out.txt', 'dist/app.js'])
  })

  it('honours strip-prefix over the derived root', async () => {
    await write('dist/lib/core.js')

    expect(await relativePaths('dist/**', { stripPrefix: 'dist/lib' })).toEqual(['core.js'])
    expect(await relativePaths('dist/**', { stripPrefix: '' })).toEqual(['lib/core.js'])
  })

  it('drops the directory structure when flattening', async () => {
    await write('dist/lib/core.js')
    await write('dist/app.js')

    expect(await relativePaths('dist/**', { flatten: true })).toEqual(['app.js', 'core.js'])
  })

  it('records the size of each asset', async () => {
    await write('dist/app.js', 'abcdef')

    const assets = await collect('dist/**')
    expect(assets[0]?.size).toBe(6)
  })

  it('returns assets sorted by path', async () => {
    await write('dist/z.js')
    await write('dist/a.js')
    await write('dist/m/n.js')

    expect(await relativePaths('dist/**')).toEqual(['a.js', 'm/n.js', 'z.js'])
  })

  it('returns nothing when the pattern matches nothing', async () => {
    await write('dist/app.js')

    expect(await relativePaths('nope/**')).toEqual([])
  })

  it('refuses two files that would collide at the same remote path', async () => {
    await write('dist/a/app.js')
    await write('dist/b/app.js')

    await expect(relativePaths('dist/**', { flatten: true })).rejects.toThrow(
      /uploaded to the same path/,
    )
  })

  it('rejects a missing working directory', async () => {
    await expect(
      collectAssets({
        patterns: 'dist/**',
        workingDirectory: path.join(fixture, 'absent'),
        stripPrefix: '',
        flatten: false,
      }),
    ).rejects.toThrow(ActionError)
  })

  it('rejects an empty pattern list', async () => {
    await expect(relativePaths('   \n # only a comment\n')).rejects.toThrow(/No `files` patterns/)
  })

  it('rejects a pattern list that only excludes', async () => {
    await expect(relativePaths('!**/*.map')).rejects.toThrow(/only exclusion patterns/)
  })
})
