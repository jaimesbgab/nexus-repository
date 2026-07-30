import * as core from '@actions/core'

export type TransferStatus = 'uploaded' | 'downloaded' | 'skipped' | 'planned'

export interface Outcome {
  /** Path inside the repository. */
  path: string
  url: string
  size: number
  status: TransferStatus
  /** Where the asset was written; only set when pulling. */
  localPath?: string
}

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'] as const

/** Human readable size, e.g. `1.4 MB`. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—'

  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024
    unit++
  }
  const rounded = unit === 0 ? String(Math.round(value)) : value.toFixed(value < 10 ? 1 : 0)
  return `${rounded} ${UNITS[unit]}`
}

/** Escapes the characters that would break out of a markdown table cell. */
function cell(text: string): string {
  return text.replace(/\|/g, '\\|')
}

export function setOutputs(outcomes: readonly Outcome[], repositoryUrl: string): void {
  const transferred = outcomes.filter((outcome) => outcome.status !== 'skipped')

  core.setOutput('count', transferred.length)
  core.setOutput('skipped', outcomes.length - transferred.length)
  core.setOutput('base-url', repositoryUrl)
  core.setOutput('urls', transferred.map((outcome) => outcome.url).join('\n'))
  core.setOutput('paths', transferred.map((outcome) => outcome.path).join('\n'))
  core.setOutput(
    'local-paths',
    transferred
      .map((outcome) => outcome.localPath)
      .filter((localPath) => localPath !== undefined)
      .join('\n'),
  )
}

/** Appends a table of what happened to the job summary. */
export async function writeSummary(
  outcomes: readonly Outcome[],
  context: { mode: 'push' | 'pull'; repository: string; repositoryUrl: string; dryRun: boolean },
): Promise<void> {
  const total = outcomes.reduce((sum, outcome) => sum + outcome.size, 0)
  const verb = context.mode === 'pull' ? 'pull' : 'push'
  const title = context.dryRun ? `Nexus ${verb} (dry run)` : `Nexus ${verb}`
  const arrow = context.mode === 'pull' ? '← ' : '→ '
  const pulling = context.mode === 'pull'

  const header = [
    { data: 'Asset', header: true },
    { data: 'Size', header: true },
    { data: 'Status', header: true },
  ]
  if (pulling) header.splice(1, 0, { data: 'Written to', header: true })

  core.summary
    .addHeading(`${title}: ${context.repository}`, 3)
    .addRaw(
      `${outcomes.length} asset${outcomes.length === 1 ? '' : 's'}, ${formatBytes(total)} ${arrow}`,
    )
    .addLink(context.repositoryUrl, context.repositoryUrl)
    .addTable([
      header,
      ...outcomes.map((outcome) => {
        const row = [
          `<a href="${outcome.url}">${cell(outcome.path)}</a>`,
          formatBytes(outcome.size),
          outcome.status,
        ]
        if (pulling) row.splice(1, 0, `<code>${cell(outcome.localPath ?? '—')}</code>`)
        return row
      }),
    ])

  await core.summary.write()
}
