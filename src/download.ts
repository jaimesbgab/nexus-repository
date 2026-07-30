import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as core from '@actions/core'
import { ActionError } from './errors.js'
import { parsePatterns } from './files.js'
import type { Config } from './inputs.js'
import { isGlob, literalPrefix } from './match.js'
import type { ListedAsset, NexusClient } from './nexus.js'
import { mapWithConcurrency } from './pool.js'
import type { Outcome } from './report.js'
import { formatBytes } from './report.js'
import type { RetryOptions } from './retry.js'
import { withRetry } from './retry.js'
import { latestGroupRoot, selectAssets } from './select.js'

interface PlannedDownload {
  asset: ListedAsset
  url: string
  /** Absolute path the asset is written to. */
  localPath: string
  skip: boolean
}

function retryOptions(config: Config, label: string): RetryOptions {
  return {
    retries: config.retries,
    delayMs: config.retryDelayMs,
    onRetry: ({ attempt, waitMs, error }) => {
      core.warning(
        `${label}: attempt ${attempt} failed (${error.message}). Retrying in ${waitMs / 1000}s.`,
      )
    },
  }
}

/**
 * True when every pattern names an exact path, so the assets can be fetched
 * directly. That path needs no browse privilege and no repository listing.
 */
function allLiteral(patterns: readonly string[], config: Config): boolean {
  return (
    patterns.length > 0 &&
    !config.latest &&
    config.match === '' &&
    patterns.every((pattern) => !pattern.startsWith('!') && isGlob(pattern) === false)
  )
}

/** The remote directory that local paths are made relative to. */
function uploadRoot(patterns: readonly string[], config: Config): string {
  if (config.stripPrefix !== '') return config.stripPrefix
  if (config.prefix !== '') return config.prefix

  const prefixes = patterns
    .filter((pattern) => !pattern.startsWith('!'))
    .map((pattern) => (isGlob(pattern) ? literalPrefix(pattern) : path.posix.dirname(pattern)))
    .map((prefix) => (prefix === '.' ? '' : prefix))

  if (prefixes.length === 0) return ''

  const split = prefixes.map((prefix) => (prefix === '' ? [] : prefix.split('/')))
  const first = split[0] as string[]
  let shared = first.length

  for (const segments of split.slice(1)) {
    let index = 0
    while (index < shared && index < segments.length && segments[index] === first[index]) index++
    shared = index
  }
  return first.slice(0, shared).join('/')
}

/** Fetches the assets named by exact paths, failing if one is missing. */
async function statLiterals(
  patterns: readonly string[],
  config: Config,
  client: NexusClient,
): Promise<ListedAsset[]> {
  const paths = patterns.map((pattern) => pattern.replace(/^\/+|\/+$/g, ''))

  const found = await mapWithConcurrency(paths, config.concurrency, async (repositoryPath) => {
    const remote = await withRetry(
      () => client.stat(repositoryPath),
      retryOptions(config, repositoryPath),
    )
    return { repositoryPath, remote }
  })

  const missing = found.filter((entry) => !entry.remote.exists).map((entry) => entry.repositoryPath)
  if (missing.length > 0 && config.failIfEmpty) {
    throw new ActionError(
      `Not in ${config.repository}: ${missing.join(', ')}`,
      'Check the paths, or use a wildcard such as `files: myapp/**` to pull whatever is there.',
    )
  }

  return found
    .filter((entry) => entry.remote.exists)
    .map((entry) => ({
      path: entry.repositoryPath,
      size: entry.remote.size,
      lastModified: null,
    }))
}

/** Works out which assets to fetch and where each one lands on disk. */
async function plan(config: Config, client: NexusClient): Promise<PlannedDownload[]> {
  const patterns = parsePatterns(config.patterns)

  if (patterns.length === 0 && config.prefix === '' && config.match === '') {
    throw new ActionError(
      'Nothing to download.',
      'Set `files` to what you want (for example `files: myapp/**`), or narrow with `prefix` / `match`.',
    )
  }

  const assets = allLiteral(patterns, config)
    ? await statLiterals(patterns, config, client)
    : selectAssets(await client.listAssets(), {
        patterns,
        prefix: config.prefix,
        match: config.match,
        latest: config.latest,
        latestBy: config.latestBy,
      })

  if (config.filename !== '' && assets.length > 1) {
    throw new ActionError(
      `\`filename\` renames a single download, but ${assets.length} assets matched.`,
      'Narrow `files`, or add `latest: true` to take only the newest.',
    )
  }

  const root =
    config.stripPrefix === '' && config.latest
      ? (latestGroupRoot(assets, config.prefix) ?? uploadRoot(patterns, config))
      : uploadRoot(patterns, config)

  const destination = path.resolve(config.workingDirectory, config.destination)
  const claimed = new Map<string, string>()

  return assets.map((asset) => {
    const relative =
      root !== '' && (asset.path === root || asset.path.startsWith(`${root}/`))
        ? asset.path.slice(root === '' ? 0 : root.length + 1)
        : asset.path

    const name =
      config.filename !== ''
        ? config.filename
        : config.flatten
          ? path.posix.basename(asset.path)
          : relative

    const localPath = path.resolve(destination, name)

    // Repository paths come from the server; never let one escape the target.
    const inside = path.relative(destination, localPath)
    if (inside.startsWith('..') || path.isAbsolute(inside)) {
      throw new ActionError(
        `${asset.path} would be written outside \`destination\`.`,
        'Set `flatten: true`, or pick a `destination` that can hold it.',
      )
    }

    const previous = claimed.get(localPath)
    if (previous !== undefined) {
      throw new ActionError(
        `${previous} and ${asset.path} would both be written to ${localPath}.`,
        config.flatten ? 'Drop `flatten` to keep the directory structure.' : undefined,
      )
    }
    claimed.set(localPath, asset.path)

    return { asset, url: client.urlFor(asset.path), localPath, skip: false }
  })
}

/** Resolves `if-exists` against the local filesystem before writing anything. */
async function applyIfExists(downloads: PlannedDownload[], config: Config): Promise<void> {
  if (config.ifExists === 'overwrite') return

  const present = await Promise.all(
    downloads.map(async (download) => {
      try {
        await fs.access(download.localPath)
        return true
      } catch {
        return false
      }
    }),
  )

  const collisions = downloads.filter((_, index) => present[index] === true)
  if (collisions.length === 0) return

  if (config.ifExists === 'fail') {
    const names = collisions.map((download) => download.localPath)
    throw new ActionError(
      `${names.length} file(s) already exist locally: ${names.slice(0, 5).join(', ')}${names.length > 5 ? ', …' : ''}`,
      'Use `if-exists: overwrite` to replace them, or `if-exists: skip` to keep them. Nothing was downloaded.',
    )
  }

  for (const download of collisions) {
    download.skip = true
    core.info(`- ${download.asset.path} (already on disk, skipped)`)
  }
}

async function pullOne(
  download: PlannedDownload,
  config: Config,
  client: NexusClient,
): Promise<Outcome> {
  const { asset, localPath, url } = download
  const base = {
    path: asset.path,
    url,
    size: asset.size ?? 0,
    localPath,
  }

  if (download.skip) return { ...base, status: 'skipped' }

  if (config.dryRun) {
    core.info(`~ ${asset.path} → ${localPath} — dry run`)
    return { ...base, status: 'planned' }
  }

  const written = await withRetry(
    () => client.download(asset.path, localPath),
    retryOptions(config, asset.path),
  )

  if (config.verify && asset.size !== null && asset.size !== written) {
    await fs.rm(localPath, { force: true })
    throw new ActionError(
      `${asset.path} arrived incomplete: expected ${asset.size} bytes, got ${written}.`,
    )
  }

  core.info(`+ ${asset.path} → ${localPath} (${formatBytes(written)})`)
  return { ...base, size: written, status: 'downloaded' }
}

/** Downloads everything the filters select, up to `concurrency` at a time. */
export async function pullAssets(config: Config, client: NexusClient): Promise<Outcome[]> {
  const downloads = await plan(config, client)

  if (downloads.length === 0) {
    const message = `Nothing in ${config.repository} matched.`
    if (config.failIfEmpty) {
      throw new ActionError(
        message,
        'Check `files`, `prefix` and `match`, or set `fail-if-empty: false`.',
      )
    }
    core.warning(message)
    return []
  }

  await applyIfExists(downloads, config)
  core.info(
    `Pulling ${downloads.length} asset${downloads.length === 1 ? '' : 's'} from ${config.repositoryUrl}`,
  )

  return mapWithConcurrency(downloads, config.concurrency, (download) =>
    pullOne(download, config, client),
  )
}
