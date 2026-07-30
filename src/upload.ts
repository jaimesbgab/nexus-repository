import * as core from '@actions/core'
import { ActionError } from './errors.js'
import type { Asset } from './files.js'
import type { Config } from './inputs.js'
import { contentTypeFor } from './mime.js'
import type { NexusClient } from './nexus.js'
import { joinRepositoryPath } from './paths.js'
import { mapWithConcurrency } from './pool.js'
import type { Outcome } from './report.js'
import { formatBytes } from './report.js'
import type { RetryOptions } from './retry.js'
import { withRetry } from './retry.js'

interface PlannedUpload {
  asset: Asset
  /** Path inside the repository. */
  repositoryPath: string
  url: string
  contentType: string
  /** Set when the asset is already present and `if-exists: skip` applies. */
  skip: boolean
}

/** Where an asset ends up inside the repository. */
export function repositoryPathFor(
  asset: Asset,
  config: Pick<Config, 'destination' | 'filename'>,
): string {
  return joinRepositoryPath(
    config.destination,
    config.filename === '' ? asset.relativePath : config.filename,
  )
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

function plan(assets: readonly Asset[], config: Config, client: NexusClient): PlannedUpload[] {
  return assets.map((asset) => {
    const repositoryPath = repositoryPathFor(asset, config)
    return {
      asset,
      repositoryPath,
      url: client.urlFor(repositoryPath),
      contentType:
        config.contentType === 'auto' ? contentTypeFor(asset.relativePath) : config.contentType,
      skip: false,
    }
  })
}

/**
 * Resolves `if-exists` before anything is written, so `fail` leaves the
 * repository untouched instead of aborting halfway through the batch.
 */
async function applyIfExists(
  uploads: PlannedUpload[],
  config: Config,
  client: NexusClient,
): Promise<void> {
  if (config.ifExists === 'overwrite') return

  const present = await mapWithConcurrency(uploads, config.concurrency, async (upload) => {
    const existing = await withRetry(
      () => client.stat(upload.repositoryPath),
      retryOptions(config, upload.repositoryPath),
    )
    return existing.exists
  })

  const collisions = uploads.filter((_, index) => present[index] === true)
  if (collisions.length === 0) return

  if (config.ifExists === 'fail') {
    const names = collisions.map((upload) => upload.repositoryPath)
    const shown = names.slice(0, 5).join(', ')
    throw new ActionError(
      `${names.length} of ${uploads.length} asset(s) already exist in ${config.repository}: ${shown}${names.length > 5 ? ', …' : ''}`,
      'Use `if-exists: overwrite` to replace them, or `if-exists: skip` to leave them alone. Nothing was uploaded.',
    )
  }

  for (const upload of collisions) {
    upload.skip = true
    core.info(`- ${upload.repositoryPath} (exists, skipped)`)
  }
}

async function pushOne(
  upload: PlannedUpload,
  config: Config,
  client: NexusClient,
): Promise<Outcome> {
  const { asset, repositoryPath, url } = upload
  const base = { path: repositoryPath, url, size: asset.size }

  if (upload.skip) return { ...base, status: 'skipped' }

  if (config.dryRun) {
    core.info(`~ ${repositoryPath} (${formatBytes(asset.size)}, ${upload.contentType}) — dry run`)
    return { ...base, status: 'planned' }
  }

  await withRetry(
    () => client.upload(asset.absolutePath, repositoryPath, upload.contentType, asset.size),
    retryOptions(config, repositoryPath),
  )

  if (config.verify) {
    const stored = await withRetry(
      () => client.stat(repositoryPath),
      retryOptions(config, repositoryPath),
    )
    if (!stored.exists) {
      throw new ActionError(
        `${repositoryPath} was accepted but cannot be found in ${config.repository}.`,
      )
    }
    if (stored.size !== null && stored.size !== asset.size) {
      throw new ActionError(
        `${repositoryPath} was stored with the wrong size: sent ${asset.size} bytes, Nexus holds ${stored.size}.`,
      )
    }
  }

  core.info(`+ ${repositoryPath} (${formatBytes(asset.size)})`)
  return { ...base, status: 'uploaded' }
}

/** Uploads every asset, up to `config.concurrency` at a time. */
export async function pushAssets(
  assets: readonly Asset[],
  config: Config,
  client: NexusClient,
): Promise<Outcome[]> {
  const uploads = plan(assets, config, client)
  await applyIfExists(uploads, config, client)

  return mapWithConcurrency(uploads, config.concurrency, (upload) =>
    pushOne(upload, config, client),
  )
}
