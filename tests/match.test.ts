import { describe, expect, it } from 'vitest'
import { ActionError } from '../src/errors.js'
import { createMatcher, globToRegExp, isGlob, literalPrefix } from '../src/match.js'

const matches = (pattern: string, path: string): boolean => globToRegExp(pattern).test(path)

describe('globToRegExp', () => {
  it.each([
    ['app.zip', 'app.zip', true],
    ['app.zip', 'app.zip.bak', false],
    ['*.zip', 'app.zip', true],
    ['*.zip', 'dir/app.zip', false],
    ['**', 'a/b/c.txt', true],
    ['**/*.zip', 'app.zip', true],
    ['**/*.zip', 'a/b/app.zip', true],
    ['**/*.zip', 'a/b/app.tar', false],
    ['myapp/**', 'myapp/1.0.0/app.js', true],
    ['myapp/**', 'other/1.0.0/app.js', false],
    ['myapp/*/app.js', 'myapp/1.0.0/app.js', true],
    ['myapp/*/app.js', 'myapp/1.0.0/lib/app.js', false],
    ['app-?.zip', 'app-1.zip', true],
    ['app-?.zip', 'app-12.zip', false],
  ])('%s vs %s', (pattern, path, expected) => {
    expect(matches(pattern, path)).toBe(expected)
  })

  it('treats regular expression characters as literals', () => {
    expect(matches('app+1.zip', 'app+1.zip')).toBe(true)
    expect(matches('app+1.zip', 'appp1.zip')).toBe(false)
    expect(matches('a.b', 'axb')).toBe(false)
  })
})

describe('isGlob', () => {
  it.each([
    ['app.zip', false],
    ['a/b/c', false],
    ['*.zip', true],
    ['a/**', true],
    ['a?.zip', true],
  ])('%s', (pattern, expected) => {
    expect(isGlob(pattern)).toBe(expected)
  })
})

describe('literalPrefix', () => {
  it.each([
    ['myapp/1.0.0/**', 'myapp/1.0.0'],
    ['myapp/**/*.zip', 'myapp'],
    ['**/*.zip', ''],
    ['*.zip', ''],
    ['myapp/app.zip', 'myapp/app.zip'],
  ])('%s -> %s', (pattern, expected) => {
    expect(literalPrefix(pattern)).toBe(expected)
  })
})

describe('createMatcher', () => {
  it('matches any of the include patterns', () => {
    const matcher = createMatcher(['a/**', 'b/**'])
    expect(matcher.matches('a/x.txt')).toBe(true)
    expect(matcher.matches('b/y.txt')).toBe(true)
    expect(matcher.matches('c/z.txt')).toBe(false)
  })

  it('lets exclusions win', () => {
    const matcher = createMatcher(['dist/**', '!**/*.map'])
    expect(matcher.matches('dist/app.js')).toBe(true)
    expect(matcher.matches('dist/app.js.map')).toBe(false)
  })

  it('treats a bare path as that path and everything under it', () => {
    const matcher = createMatcher(['myapp/1.0.0'])
    expect(matcher.matches('myapp/1.0.0')).toBe(true)
    expect(matcher.matches('myapp/1.0.0/app.js')).toBe(true)
    expect(matcher.matches('myapp/1.0.1/app.js')).toBe(false)
  })

  it('ignores surrounding slashes', () => {
    expect(createMatcher(['/myapp/1.0.0/']).matches('myapp/1.0.0/app.js')).toBe(true)
  })

  it('reports the literal prefixes for narrowing a listing', () => {
    expect(createMatcher(['myapp/1.0.0/**', 'other/*.zip']).prefixes).toEqual([
      'myapp/1.0.0',
      'other',
    ])
  })

  it('rejects a pattern list that only excludes', () => {
    expect(() => createMatcher(['!**/*.map'])).toThrow(ActionError)
  })

  it('rejects an empty pattern', () => {
    expect(() => createMatcher(['/'])).toThrow(ActionError)
  })
})
