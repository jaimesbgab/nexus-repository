import { ActionError } from './errors.js'

export type AuthMode = 'basic' | 'basic-encoded' | 'bearer'

export interface Credential {
  /** Value for the `Authorization` header. */
  header: string
  /** Which form was detected, for logging. Never includes the secret itself. */
  mode: AuthMode
}

const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/

/** True when `value` decodes from base64 to a `something:something` pair. */
function isEncodedBasicPair(value: string): boolean {
  if (value.length % 4 !== 0 || !BASE64_RE.test(value)) return false
  const decoded = Buffer.from(value, 'base64').toString('utf8')
  // Re-encoding must round-trip, otherwise it was not base64 to begin with.
  if (Buffer.from(decoded, 'utf8').toString('base64') !== value) return false
  const separator = decoded.indexOf(':')
  return separator > 0 && separator < decoded.length - 1
}

function basic(user: string, secret: string): string {
  return `Basic ${Buffer.from(`${user}:${secret}`, 'utf8').toString('base64')}`
}

/**
 * Turns whatever the user supplied into an `Authorization` header.
 *
 * Nexus authenticates raw uploads with HTTP Basic, and its "Access user token"
 * dialog hands out three different shapes of the same credential, so all three
 * are accepted:
 *
 *  - `username` + `password`           -> Basic
 *  - `token` containing a colon        -> Basic (`nameCode:passCode`)
 *  - `token` that is a base64 pair     -> Basic, already encoded
 *  - any other `token`                 -> Bearer (Nexus behind an SSO proxy)
 */
export function resolveCredential(input: {
  token: string
  username: string
  password: string
}): Credential {
  const token = input.token.trim()
  const username = input.username.trim()

  if (username !== '') {
    return { header: basic(username, input.password), mode: 'basic' }
  }

  if (input.password !== '' && input.password.trim() !== '') {
    throw new ActionError(
      '`password` was supplied without `username`.',
      'Add `username`, or pass the whole credential as `token: user:password`.',
    )
  }

  if (token === '') {
    throw new ActionError(
      'No credentials supplied.',
      'Set `token` (for example `token: ${{ secrets.NEXUS_TOKEN }}`), or both `username` and `password`.',
    )
  }

  const separator = token.indexOf(':')
  if (separator > 0) {
    return { header: basic(token.slice(0, separator), token.slice(separator + 1)), mode: 'basic' }
  }

  if (isEncodedBasicPair(token)) {
    return { header: `Basic ${token}`, mode: 'basic-encoded' }
  }

  return { header: `Bearer ${token}`, mode: 'bearer' }
}
