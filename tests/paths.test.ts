import { describe, expect, it } from 'vitest'
import { ActionError } from '../src/errors.js'
import {
  assertFileName,
  assertRepositoryName,
  encodeRepositoryPath,
  joinRepositoryPath,
  normalizeDirectory,
  resolveRepositoryUrl,
} from '../src/paths.js'

describe('resolveRepositoryUrl', () => {
  it.each([
    ['https://nexus.example.com', 'https://nexus.example.com/repository/raw'],
    ['https://nexus.example.com/', 'https://nexus.example.com/repository/raw'],
    ['  https://nexus.example.com  ', 'https://nexus.example.com/repository/raw'],
    ['https://nexus.example.com/repository', 'https://nexus.example.com/repository/raw'],
    ['https://nexus.example.com/repository/', 'https://nexus.example.com/repository/raw'],
    ['https://nexus.example.com/repository/raw', 'https://nexus.example.com/repository/raw'],
    ['https://nexus.example.com/repository/raw/', 'https://nexus.example.com/repository/raw'],
    // Nexus served from a sub-path keeps that sub-path.
    ['https://nexus.example.com/nexus', 'https://nexus.example.com/nexus/repository/raw'],
    ['http://localhost:8081', 'http://localhost:8081/repository/raw'],
  ])('normalizes %s', (input, expected) => {
    expect(resolveRepositoryUrl(input, 'raw')).toBe(expected)
  })

  it('assumes https when no scheme is given', () => {
    expect(resolveRepositoryUrl('nexus.example.com', 'raw')).toBe(
      'https://nexus.example.com/repository/raw',
    )
  })

  it('drops a trailing path below the repository', () => {
    expect(resolveRepositoryUrl('https://nexus.example.com/repository/raw/some/dir', 'raw')).toBe(
      'https://nexus.example.com/repository/raw',
    )
  })

  it('rejects a url naming a different repository', () => {
    expect(() => resolveRepositoryUrl('https://nexus.example.com/repository/other', 'raw')).toThrow(
      ActionError,
    )
  })

  it.each([
    ['ftp://nexus.example.com'],
    ['https://nexus.example.com?a=1'],
    ['https://nexus.example.com#x'],
  ])('rejects %s', (input) => {
    expect(() => resolveRepositoryUrl(input, 'raw')).toThrow(ActionError)
  })

  it('rejects an empty url', () => {
    expect(() => resolveRepositoryUrl('   ', 'raw')).toThrow(/`url` is required/)
  })
})

describe('assertRepositoryName', () => {
  it.each([['raw'], ['raw-hosted'], ['raw.hosted'], ['raw_1']])('accepts %s', (name) => {
    expect(assertRepositoryName(name)).toBe(name)
  })

  it.each([[''], ['   '], ['raw/hosted'], ['https://x/repository/raw'], ['-raw'], ['a b']])(
    'rejects %s',
    (name) => {
      expect(() => assertRepositoryName(name)).toThrow(ActionError)
    },
  )
})

describe('normalizeDirectory', () => {
  it.each([
    ['', ''],
    ['/', ''],
    ['app/1.0.0', 'app/1.0.0'],
    ['/app/1.0.0/', 'app/1.0.0'],
    ['app//1.0.0', 'app/1.0.0'],
    ['./app/./1.0.0', 'app/1.0.0'],
    ['app\\1.0.0', 'app/1.0.0'],
    ['  app/1.0.0  ', 'app/1.0.0'],
  ])('normalizes %s to %s', (input, expected) => {
    expect(normalizeDirectory(input)).toBe(expected)
  })

  it('rejects parent traversal', () => {
    expect(() => normalizeDirectory('app/../../etc')).toThrow(/must not contain ".."/)
  })
})

describe('assertFileName', () => {
  it('accepts a bare name', () => {
    expect(assertFileName(' app.zip ')).toBe('app.zip')
  })

  it.each([['a/b.zip'], ['a\\b.zip'], ['..'], ['.'], ['  ']])('rejects %s', (name) => {
    expect(() => assertFileName(name)).toThrow(ActionError)
  })
})

describe('joinRepositoryPath', () => {
  it('drops empty parts and duplicate slashes', () => {
    expect(joinRepositoryPath('', 'app/1.0.0', '', 'bin//app.zip')).toBe('app/1.0.0/bin/app.zip')
  })

  it('returns an empty string for no parts', () => {
    expect(joinRepositoryPath('', '')).toBe('')
  })
})

describe('encodeRepositoryPath', () => {
  it('keeps slashes and encodes the rest', () => {
    expect(encodeRepositoryPath('app/1.0.0/my file (1).zip')).toBe('app/1.0.0/my%20file%20(1).zip')
  })

  it('encodes characters that would change the url', () => {
    expect(encodeRepositoryPath('a/b?c#d.txt')).toBe('a/b%3Fc%23d.txt')
  })
})
