import { ActionError } from './errors.js'

/**
 * Glob matching for repository paths.
 *
 * Pulling cannot use `@actions/glob`, which walks a filesystem — the candidates
 * are paths reported by Nexus. The supported syntax is the useful subset:
 *
 *   `*`   any run of characters except `/`
 *   `**`  any run of characters, `/` included
 *   `?`   exactly one character except `/`
 *   `!`   at the start of a pattern, excludes what earlier patterns matched
 *
 * A pattern with no wildcard matches that exact path, or everything beneath it
 * when it names a directory — so `myapp/1.2.3` behaves like `myapp/1.2.3/**`.
 */
const REGEXP_SPECIAL = /[.+^${}()|[\]\\]/

export function isGlob(pattern: string): boolean {
  return /[*?]/.test(pattern)
}

/** The leading part of a pattern before its first wildcard. */
export function literalPrefix(pattern: string): string {
  const wildcard = pattern.search(/[*?]/)
  const head = wildcard === -1 ? pattern : pattern.slice(0, wildcard)
  const lastSlash = head.lastIndexOf('/')

  if (wildcard === -1) return head
  return lastSlash === -1 ? '' : head.slice(0, lastSlash)
}

export function globToRegExp(pattern: string): RegExp {
  let source = ''

  for (let index = 0; index < pattern.length; index++) {
    const character = pattern[index] as string

    if (character === '*') {
      const doubled = pattern[index + 1] === '*'
      if (doubled) {
        index++
        if (pattern[index + 1] === '/') {
          // `**/` may also match nothing at all, so `**/x` matches a bare `x`.
          index++
          source += '(?:.*/)?'
        } else {
          source += '.*'
        }
      } else {
        source += '[^/]*'
      }
      continue
    }

    if (character === '?') {
      source += '[^/]'
      continue
    }

    source += REGEXP_SPECIAL.test(character) ? `\\${character}` : character
  }

  return new RegExp(`^${source}$`)
}

export interface PathMatcher {
  matches(path: string): boolean
  /** Literal prefixes of the including patterns, for narrowing a server-side listing. */
  prefixes: string[]
}

/** Builds a matcher from `files`-style patterns, where `!` excludes. */
export function createMatcher(patterns: readonly string[]): PathMatcher {
  const include: RegExp[] = []
  const exclude: RegExp[] = []
  const prefixes: string[] = []

  for (const pattern of patterns) {
    const negated = pattern.startsWith('!')
    const body = (negated ? pattern.slice(1) : pattern).trim().replace(/^\/+|\/+$/g, '')

    if (body === '') {
      throw new ActionError(`\`files\` contains an empty pattern: ${pattern}`)
    }

    if (negated) {
      exclude.push(globToRegExp(body))
      continue
    }

    include.push(globToRegExp(body))
    if (!isGlob(body)) {
      // A plain path also stands for everything below it.
      include.push(globToRegExp(`${body}/**`))
    }
    prefixes.push(literalPrefix(body))
  }

  if (include.length === 0) {
    throw new ActionError('`files` contains only exclusion patterns.')
  }

  return {
    prefixes,
    matches: (path) =>
      include.some((expression) => expression.test(path)) &&
      !exclude.some((expression) => expression.test(path)),
  }
}
