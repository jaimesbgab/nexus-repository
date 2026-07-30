import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as glob from '@actions/glob'
import { ActionError } from './errors.js'

export interface Asset {
  /** Absolute path on disk. */
  absolutePath: string
  /** Path relative to the upload root; always uses `/`. */
  relativePath: string
  size: number
}

export interface CollectOptions {
  /** Raw `files` input, one pattern per line; `!` prefixes an exclusion. */
  patterns: string
  workingDirectory: string
  /** Explicit root to make paths relative to. Empty means "derive it". */
  stripPrefix: string
  /** Ignore directory structure and upload every file by its base name. */
  flatten: boolean
}

/** Longest directory shared by every path. Assumes absolute, normalized input. */
export function commonDirectory(directories: readonly string[]): string {
  if (directories.length === 0) return ''

  const split = directories.map((directory) => directory.split(path.sep))
  const first = split[0] as string[]
  let shared = first.length

  for (const segments of split.slice(1)) {
    let index = 0
    while (index < shared && index < segments.length && segments[index] === first[index]) index++
    shared = index
  }
  return first.slice(0, shared).join(path.sep) || path.sep
}

/** Splits the `files` input into glob patterns, dropping blanks and `#` comments. */
export function parsePatterns(patterns: string): string[] {
  return patterns
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'))
}

/** Rewrites a pattern so it resolves against `workingDirectory` instead of cwd. */
function anchorPattern(pattern: string, workingDirectory: string): string {
  const negated = pattern.startsWith('!')
  const body = negated ? pattern.slice(1).trim() : pattern
  const anchored = path.isAbsolute(body) ? path.normalize(body) : path.join(workingDirectory, body)
  return negated ? `!${anchored}` : anchored
}

async function assertDirectory(directory: string): Promise<void> {
  let stats
  try {
    stats = await fs.stat(directory)
  } catch {
    throw new ActionError(`\`working-directory\` does not exist: ${directory}`)
  }
  if (!stats.isDirectory()) {
    throw new ActionError(`\`working-directory\` is not a directory: ${directory}`)
  }
}

/** Directory each search path contributes to the upload root. */
async function rootCandidate(searchPath: string): Promise<string> {
  try {
    const stats = await fs.stat(searchPath)
    return stats.isDirectory() ? searchPath : path.dirname(searchPath)
  } catch {
    // A glob search path that does not exist yet still tells us the intended root.
    return path.dirname(searchPath)
  }
}

/**
 * Expands the `files` patterns into the assets to upload, and works out the
 * remote path of each one.
 *
 * The upload root defaults to the deepest directory shared by the patterns, so
 * `files: dist/**` uploads `dist/app/main.js` as `app/main.js` — the same rule
 * `actions/upload-artifact` uses.
 */
export async function collectAssets(options: CollectOptions): Promise<Asset[]> {
  const workingDirectory = path.resolve(options.workingDirectory)
  await assertDirectory(workingDirectory)

  const patterns = parsePatterns(options.patterns)
  if (patterns.length === 0) {
    throw new ActionError(
      'No `files` patterns supplied.',
      'Set `files` to the paths to upload, e.g. `files: dist/**`.',
    )
  }
  if (patterns.every((pattern) => pattern.startsWith('!'))) {
    throw new ActionError('`files` contains only exclusion patterns.')
  }

  const globber = await glob.create(
    patterns.map((pattern) => anchorPattern(pattern, workingDirectory)).join('\n'),
    { followSymbolicLinks: true, implicitDescendants: true, matchDirectories: false },
  )

  const matches = await globber.glob()

  let root: string
  if (options.stripPrefix !== '') {
    root = path.resolve(workingDirectory, options.stripPrefix)
    await assertDirectory(root)
  } else {
    const candidates = await Promise.all(globber.getSearchPaths().map(rootCandidate))
    root = commonDirectory(candidates) || workingDirectory
  }

  const assets: Asset[] = []
  const claimed = new Map<string, string>()

  for (const absolutePath of matches) {
    const stats = await fs.stat(absolutePath)
    if (!stats.isFile()) continue

    const relative = path.relative(root, absolutePath)
    const outsideRoot = relative === '' || relative.startsWith('..') || path.isAbsolute(relative)
    const relativePath = (
      options.flatten || outsideRoot ? path.basename(absolutePath) : relative
    ).replaceAll(path.sep, '/')

    const previous = claimed.get(relativePath)
    if (previous !== undefined) {
      throw new ActionError(
        `Two files would be uploaded to the same path "${relativePath}": ${previous} and ${absolutePath}`,
        options.flatten
          ? 'Drop `flatten`, or narrow `files` so the base names are unique.'
          : 'Narrow `files`, or set `strip-prefix` to a common parent directory.',
      )
    }
    claimed.set(relativePath, absolutePath)
    assets.push({ absolutePath, relativePath, size: stats.size })
  }

  return assets.sort((left, right) => left.relativePath.localeCompare(right.relativePath))
}
