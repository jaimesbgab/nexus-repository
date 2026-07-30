import * as core from '@actions/core'
import type { Credential } from './auth.js'
import { resolveCredential } from './auth.js'
import { ActionError } from './errors.js'
import {
  assertFileName,
  assertRepositoryName,
  normalizeDirectory,
  resolveNexusUrls,
} from './paths.js'
import type { LatestBy } from './select.js'

export type IfExists = 'overwrite' | 'skip' | 'fail'
export type Mode = 'push' | 'pull'

const IF_EXISTS_VALUES: readonly IfExists[] = ['overwrite', 'skip', 'fail']
const MODE_VALUES: readonly Mode[] = ['push', 'pull']
const LATEST_BY_VALUES: readonly LatestBy[] = ['name', 'modified']

const TRUTHY = new Set(['true', '1', 'yes', 'y', 'on'])
const FALSY = new Set(['false', '0', 'no', 'n', 'off'])

export interface Config {
  /** `push` uploads local files; `pull` downloads repository assets. */
  mode: Mode
  repository: string
  /** Root of the Nexus service, for the REST API. */
  serviceUrl: string
  /** Content URL of the repository, without a trailing slash. */
  repositoryUrl: string
  credential: Credential
  /** Raw `files` input; parsed later by the file collector. */
  patterns: string
  /** Repository directory when pushing, local directory when pulling. */
  destination: string
  /** Empty unless the user overrides the file name. */
  filename: string
  stripPrefix: string
  flatten: boolean
  ifExists: IfExists
  /** `auto` means "derive from the file extension". */
  contentType: string
  verify: boolean
  concurrency: number
  retries: number
  retryDelayMs: number
  timeoutMs: number
  workingDirectory: string
  failIfEmpty: boolean
  insecure: boolean
  dryRun: boolean
  summary: boolean

  // Pull-only filters.
  /** Repository path every asset must sit under. */
  prefix: string
  /** Regular expression the repository path must match. */
  match: string
  /** Keep only the newest version group. */
  latest: boolean
  latestBy: LatestBy
}

/** Reads the first of `names` that was given a value, reporting which one it was. */
function aliased(names: [string, string]): { value: string; name: string } {
  const [primary, alias] = names
  const primaryValue = core.getInput(primary).trim()
  const aliasValue = core.getInput(alias).trim()

  if (primaryValue !== '' && aliasValue !== '' && primaryValue !== aliasValue) {
    throw new ActionError(
      `\`${primary}\` and \`${alias}\` were both set to different values.`,
      `Keep \`${primary}\` only.`,
    )
  }
  return primaryValue !== ''
    ? { value: primaryValue, name: primary }
    : { value: aliasValue, name: alias }
}

function booleanInput(name: string, fallback: boolean): boolean {
  const value = core.getInput(name).trim().toLowerCase()
  if (value === '') return fallback
  if (TRUTHY.has(value)) return true
  if (FALSY.has(value)) return false
  throw new ActionError(`\`${name}\` must be true or false, got: ${value}`)
}

function integerInput(name: string, fallback: number, min: number, max: number): number {
  const raw = core.getInput(name).trim()
  if (raw === '') return fallback

  const value = Number(raw)
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new ActionError(
      `\`${name}\` must be a whole number between ${min} and ${max}, got: ${raw}`,
    )
  }
  return value
}

/** Reads an input constrained to a fixed set of words. */
function choiceInput<T extends string>(name: string, allowed: readonly T[], fallback: T): T {
  const raw = core.getInput(name).trim().toLowerCase()
  if (raw === '') return fallback
  if ((allowed as readonly string[]).includes(raw)) return raw as T
  throw new ActionError(`\`${name}\` must be one of ${allowed.join(', ')}, got: ${raw}`)
}

/** Validates a regular expression input early, where the error is clearest. */
function regexpInput(name: string): string {
  const raw = core.getInput(name).trim()
  if (raw === '') return ''

  try {
    new RegExp(raw)
  } catch (error) {
    throw new ActionError(
      `\`${name}\` is not a valid regular expression: ${raw}`,
      error instanceof Error ? error.message : undefined,
    )
  }
  return raw
}

/**
 * Reads and validates every input. Masks the credentials before anything else
 * so they cannot reach the log, even through an error message.
 */
export function readConfig(): Config {
  const token = core.getInput('token')
  const password = core.getInput('password')
  for (const secret of [token, password]) {
    if (secret.trim() !== '') core.setSecret(secret.trim())
  }

  const mode = choiceInput('mode', MODE_VALUES, 'push')
  const repository = assertRepositoryName(core.getInput('repository'))
  const url = aliased(['url', 'nexus-url'])
  const files = aliased(['files', 'source'])
  const filename = core.getInput('filename').trim()
  const destination = core.getInput('destination').trim()

  return {
    mode,
    repository,
    ...resolveNexusUrls(url.value, repository),
    credential: resolveCredential({ token, username: core.getInput('username'), password }),
    patterns: files.value,
    // Pulling writes to the local filesystem, so the value stays a plain path.
    destination: mode === 'pull' ? destination || '.' : normalizeDirectory(destination),
    filename: filename === '' ? '' : assertFileName(filename),
    stripPrefix: normalizeDirectory(core.getInput('strip-prefix'), 'strip-prefix'),
    flatten: booleanInput('flatten', false),
    ifExists: choiceInput('if-exists', IF_EXISTS_VALUES, 'overwrite'),
    prefix: normalizeDirectory(core.getInput('prefix'), 'prefix'),
    match: regexpInput('match'),
    latest: booleanInput('latest', false),
    latestBy: choiceInput('latest-by', LATEST_BY_VALUES, 'name'),
    contentType: core.getInput('content-type').trim() || 'auto',
    verify: booleanInput('verify', true),
    concurrency: integerInput('concurrency', 4, 1, 16),
    retries: integerInput('retries', 3, 0, 10),
    retryDelayMs: integerInput('retry-delay', 3, 0, 300) * 1000,
    timeoutMs: integerInput('timeout', 120, 0, 86_400) * 1000,
    workingDirectory: core.getInput('working-directory').trim() || '.',
    failIfEmpty: booleanInput('fail-if-empty', true),
    insecure: booleanInput('insecure', false),
    dryRun: booleanInput('dry-run', false),
    summary: booleanInput('summary', true),
  }
}
