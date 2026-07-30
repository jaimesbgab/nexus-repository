import { ActionError } from './errors.js'

const REPOSITORY_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/** Segment Nexus reserves for repository content, e.g. `/repository/raw-hosted/...`. */
const REPOSITORY_SEGMENT = 'repository'

export function assertRepositoryName(repository: string): string {
  const name = repository.trim()
  if (name === '') {
    throw new ActionError(
      '`repository` is required.',
      'Set it to the name of a raw (hosted) repository, e.g. `repository: raw-hosted`.',
    )
  }
  if (!REPOSITORY_NAME_RE.test(name)) {
    throw new ActionError(
      `\`repository\` is not a valid Nexus repository name: ${name}`,
      'Use the repository name only — not a URL and not a path.',
    )
  }
  return name
}

export interface NexusUrls {
  /** Root of the Nexus service — where `/service/rest/...` lives. */
  serviceUrl: string
  /** Where repository content lives: `<serviceUrl>/repository/<name>`. */
  repositoryUrl: string
}

/**
 * Works out both URLs from whatever the user supplied, accepting either a bare
 * service URL or one that already points at the repository.
 *
 *   https://nexus.example.com                      -> https://nexus.example.com/repository/raw
 *   https://nexus.example.com/                     -> https://nexus.example.com/repository/raw
 *   https://nexus.example.com/repository           -> https://nexus.example.com/repository/raw
 *   https://nexus.example.com/repository/raw       -> https://nexus.example.com/repository/raw
 *   https://nexus.example.com/nexus (sub-path)     -> https://nexus.example.com/nexus/repository/raw
 */
export function resolveNexusUrls(rawUrl: string, repository: string): NexusUrls {
  const name = assertRepositoryName(repository)
  let value = rawUrl.trim()

  if (value === '') {
    throw new ActionError(
      '`url` is required.',
      'Set it to your Nexus base URL, e.g. `url: https://nexus.example.com`.',
    )
  }
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(value)) {
    value = `https://${value}`
  }

  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new ActionError(`\`url\` is not a valid URL: ${rawUrl}`)
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new ActionError(
      `\`url\` must use http or https, got: ${parsed.protocol.replace(':', '')}`,
    )
  }
  if (parsed.search !== '' || parsed.hash !== '') {
    throw new ActionError('`url` must not contain a query string or fragment.')
  }

  const segments = parsed.pathname.split('/').filter((segment) => segment !== '')
  const marker = segments.lastIndexOf(REPOSITORY_SEGMENT)

  if (marker >= 0 && marker < segments.length - 1) {
    const given = segments[marker + 1]
    if (given !== name) {
      throw new ActionError(
        `\`url\` points at repository "${given}" but \`repository\` is "${name}".`,
        'Drop the /repository/... part from `url`, or make the two agree.',
      )
    }
  }

  // Everything before /repository is the service root, sub-path and all.
  const base = marker === -1 ? segments : segments.slice(0, marker)
  const serviceUrl = base.length === 0 ? parsed.origin : `${parsed.origin}/${base.join('/')}`

  return { serviceUrl, repositoryUrl: `${serviceUrl}/${REPOSITORY_SEGMENT}/${name}` }
}

/** Convenience wrapper for callers that only need the content URL. */
export function resolveRepositoryUrl(rawUrl: string, repository: string): string {
  return resolveNexusUrls(rawUrl, repository).repositoryUrl
}

/**
 * Normalizes a directory inside the repository to `a/b` form: no leading or
 * trailing slash, no empty, `.` or `..` segments.
 */
export function normalizeDirectory(directory: string, inputName = 'destination'): string {
  const segments = directory
    .trim()
    .replace(/\\/g, '/')
    .split('/')
    .filter((segment) => segment !== '' && segment !== '.')

  for (const segment of segments) {
    if (segment === '..') {
      throw new ActionError(`\`${inputName}\` must not contain ".." segments: ${directory}`)
    }
  }
  return segments.join('/')
}

/** Rejects anything that is not a bare file name. */
export function assertFileName(filename: string): string {
  const name = filename.trim()
  if (name === '' || name === '.' || name === '..' || /[/\\]/.test(name)) {
    throw new ActionError(
      `\`filename\` must be a single file name, got: ${filename}`,
      'Use `destination` for the directory part.',
    )
  }
  return name
}

/** Joins repository path parts, dropping empty ones. */
export function joinRepositoryPath(...parts: string[]): string {
  return parts
    .flatMap((part) => part.split('/'))
    .filter((segment) => segment !== '')
    .join('/')
}

/** Percent-encodes each segment while keeping the slashes intact. */
export function encodeRepositoryPath(path: string): string {
  return path
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/')
}
