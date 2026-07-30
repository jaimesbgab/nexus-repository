import * as core from '@actions/core'
import { pullAssets } from './download.js'
import { ActionError } from './errors.js'
import { collectAssets } from './files.js'
import type { Config } from './inputs.js'
import { readConfig } from './inputs.js'
import { NexusClient } from './nexus.js'
import type { Outcome } from './report.js'
import { setOutputs, writeSummary } from './report.js'
import { pushAssets } from './upload.js'

async function push(config: Config, client: NexusClient): Promise<Outcome[]> {
  const assets = await collectAssets({
    patterns: config.patterns,
    workingDirectory: config.workingDirectory,
    stripPrefix: config.stripPrefix,
    flatten: config.flatten,
  })

  if (assets.length === 0) {
    const message = 'No files matched the `files` patterns.'
    if (config.failIfEmpty) {
      throw new ActionError(
        message,
        'Check the patterns and `working-directory`, or set `fail-if-empty: false`.',
      )
    }
    core.warning(message)
    return []
  }

  if (config.filename !== '' && assets.length > 1) {
    throw new ActionError(
      `\`filename\` renames a single upload, but ${assets.length} files matched.`,
      'Narrow `files` to one file, or drop `filename`.',
    )
  }

  core.info(
    `Pushing ${assets.length} file${assets.length === 1 ? '' : 's'} to ${config.repositoryUrl}` +
      `${config.destination === '' ? '' : `/${config.destination}`}`,
  )

  return pushAssets(assets, config, client)
}

async function run(): Promise<void> {
  const config = readConfig()
  core.info(`Mode: ${config.mode} (auth: ${config.credential.mode})`)

  if (config.insecure) {
    core.warning('`insecure: true` — the Nexus TLS certificate is not being verified.')
  }

  const client = new NexusClient({
    serviceUrl: config.serviceUrl,
    repositoryUrl: config.repositoryUrl,
    repository: config.repository,
    authorization: config.credential.header,
    timeoutMs: config.timeoutMs,
    insecure: config.insecure,
  })

  let outcomes: Outcome[]
  try {
    outcomes =
      config.mode === 'pull' ? await pullAssets(config, client) : await push(config, client)
  } finally {
    client.dispose()
  }

  setOutputs(outcomes, config.repositoryUrl)
  if (config.summary && outcomes.length > 0) {
    await writeSummary(outcomes, {
      mode: config.mode,
      repository: config.repository,
      repositoryUrl: config.repositoryUrl,
      dryRun: config.dryRun,
    })
  }
}

function reportFailure(error: unknown): void {
  if (error instanceof ActionError) {
    core.setFailed(error.message)
    if (error.hint !== undefined) core.info(`Hint: ${error.hint}`)
    return
  }
  if (error instanceof Error) {
    core.setFailed(error.message)
    if (error.stack !== undefined) core.debug(error.stack)
    return
  }
  core.setFailed(String(error))
}

await run().catch(reportFailure)
