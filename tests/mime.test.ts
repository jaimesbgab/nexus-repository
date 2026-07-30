import { describe, expect, it } from 'vitest'
import { DEFAULT_CONTENT_TYPE, contentTypeFor } from '../src/mime.js'

describe('contentTypeFor', () => {
  it.each([
    ['app.zip', 'application/zip'],
    ['app.JAR', 'application/java-archive'],
    ['notes.txt', 'text/plain'],
    ['bundle.tar.gz', 'application/gzip'],
    ['bundle.tar.xz', 'application/x-xz'],
    ['app.apk', 'application/vnd.android.package-archive'],
    ['meta.json', 'application/json'],
  ])('maps %s', (name, expected) => {
    expect(contentTypeFor(name)).toBe(expected)
  })

  it.each([['README'], ['archive.unknown'], ['trailing.'], ['.gitignore']])(
    'falls back for %s',
    (name) => {
      expect(contentTypeFor(name)).toBe(DEFAULT_CONTENT_TYPE)
    },
  )
})
