import { describe, expect, it } from 'vitest'
import { ActionError } from '../src/errors.js'
import type { ListedAsset } from '../src/nexus.js'
import {
  compareNatural,
  keepLatest,
  latestGroupRoot,
  selectAssets,
  underPrefix,
  versionGroup,
} from '../src/select.js'

const asset = (path: string, lastModified: string | null = null): ListedAsset => ({
  path,
  size: 10,
  lastModified,
})

const paths = (assets: readonly ListedAsset[]): string[] => assets.map((entry) => entry.path)

const defaults = {
  patterns: [],
  prefix: '',
  match: '',
  latest: false,
  latestBy: 'modified',
} as const

describe('compareNatural', () => {
  it('orders version numbers numerically', () => {
    expect(compareNatural('1.10.0', '1.9.0')).toBeGreaterThan(0)
    expect(compareNatural('1.2.0', '1.2.0')).toBe(0)
    expect(compareNatural('v2', 'v10')).toBeLessThan(0)
  })

  it('treats a prefix as smaller', () => {
    expect(compareNatural('1.2', '1.2.1')).toBeLessThan(0)
  })
})

describe('underPrefix', () => {
  it.each([
    ['myapp/1.0.0/app.js', 'myapp', true],
    ['myapp/1.0.0/app.js', 'myapp/1.0.0', true],
    ['myapp2/1.0.0/app.js', 'myapp', false],
    ['myapp', 'myapp', true],
    ['anything', '', true],
  ])('%s under %s', (path, prefix, expected) => {
    expect(underPrefix(path, prefix)).toBe(expected)
  })
})

describe('versionGroup', () => {
  it('takes the first segment below the prefix', () => {
    expect(versionGroup('myapp/1.2.3/lib/core.js', 'myapp')).toBe('1.2.3')
    expect(versionGroup('myapp/1.2.3/app.js', '')).toBe('myapp')
  })

  it('makes a file directly under the prefix its own group', () => {
    expect(versionGroup('myapp/app.zip', 'myapp')).toBe('app.zip')
  })
})

describe('keepLatest', () => {
  const assets = [
    asset('myapp/1.0.0/app.js', '2026-01-01T00:00:00Z'),
    asset('myapp/1.0.0/lib.js', '2026-01-01T00:00:00Z'),
    asset('myapp/1.10.0/app.js', '2026-03-01T00:00:00Z'),
    asset('myapp/1.9.0/app.js', '2026-02-01T00:00:00Z'),
  ]

  it('keeps every asset of the newest group by timestamp', () => {
    expect(paths(keepLatest(assets, 'myapp', 'modified'))).toEqual(['myapp/1.10.0/app.js'])
  })

  it('keeps every asset of the highest group by name', () => {
    expect(paths(keepLatest(assets, 'myapp', 'name'))).toEqual(['myapp/1.10.0/app.js'])
  })

  it('prefers 1.10.0 over 1.9.0 when ranking by name', () => {
    const stale = [asset('myapp/1.9.0/a'), asset('myapp/1.10.0/a')]
    expect(paths(keepLatest(stale, 'myapp', 'name'))).toEqual(['myapp/1.10.0/a'])
  })

  it('returns the whole group, not just one file', () => {
    const grouped = [
      asset('myapp/2.0.0/a.js', '2026-05-01T00:00:00Z'),
      asset('myapp/2.0.0/b.js', '2026-05-01T00:00:00Z'),
      asset('myapp/1.0.0/a.js', '2026-01-01T00:00:00Z'),
    ]
    expect(paths(keepLatest(grouped, 'myapp', 'modified')).sort()).toEqual([
      'myapp/2.0.0/a.js',
      'myapp/2.0.0/b.js',
    ])
  })

  it('falls back to the name when no timestamps are reported', () => {
    const undated = [asset('myapp/1.0.0/a'), asset('myapp/2.0.0/a')]
    expect(paths(keepLatest(undated, 'myapp', 'modified'))).toEqual(['myapp/2.0.0/a'])
  })

  it('handles an empty list', () => {
    expect(keepLatest([], 'myapp', 'modified')).toEqual([])
  })
})

describe('latestGroupRoot', () => {
  it('returns the version directory so local paths stay stable', () => {
    const assets = [asset('myapp/2.0.0/a.js'), asset('myapp/2.0.0/lib/b.js')]
    expect(latestGroupRoot(assets, 'myapp')).toBe('myapp/2.0.0')
  })

  it('works without a prefix', () => {
    expect(latestGroupRoot([asset('2.0.0/a.js')], '')).toBe('2.0.0')
  })

  it('returns null when the assets sit directly under the prefix', () => {
    expect(latestGroupRoot([asset('myapp/app.zip')], 'myapp')).toBeNull()
  })

  it('returns null for an empty list', () => {
    expect(latestGroupRoot([], 'myapp')).toBeNull()
  })
})

describe('selectAssets', () => {
  const all = [
    asset('myapp/1.0.0/app.js', '2026-01-01T00:00:00Z'),
    asset('myapp/1.0.0/app.js.map', '2026-01-01T00:00:00Z'),
    asset('myapp/2.0.0/app.js', '2026-02-01T00:00:00Z'),
    asset('other/thing.txt', '2026-03-01T00:00:00Z'),
  ]

  it('returns everything when nothing narrows it', () => {
    expect(paths(selectAssets(all, defaults))).toHaveLength(4)
  })

  it('filters by prefix', () => {
    expect(paths(selectAssets(all, { ...defaults, prefix: 'myapp' }))).toEqual([
      'myapp/1.0.0/app.js',
      'myapp/1.0.0/app.js.map',
      'myapp/2.0.0/app.js',
    ])
  })

  it('filters by glob patterns', () => {
    expect(paths(selectAssets(all, { ...defaults, patterns: ['myapp/**', '!**/*.map'] }))).toEqual([
      'myapp/1.0.0/app.js',
      'myapp/2.0.0/app.js',
    ])
  })

  it('filters by regular expression', () => {
    expect(paths(selectAssets(all, { ...defaults, match: '\\.map$' }))).toEqual([
      'myapp/1.0.0/app.js.map',
    ])
  })

  it('combines prefix, match and latest', () => {
    expect(
      paths(selectAssets(all, { ...defaults, prefix: 'myapp', match: '\\.js$', latest: true })),
    ).toEqual(['myapp/2.0.0/app.js'])
  })

  it('rejects a broken regular expression', () => {
    expect(() => selectAssets(all, { ...defaults, match: '([' })).toThrow(ActionError)
  })

  it('sorts the result by path', () => {
    const shuffled = [asset('b.txt'), asset('a.txt')]
    expect(paths(selectAssets(shuffled, defaults))).toEqual(['a.txt', 'b.txt'])
  })
})
