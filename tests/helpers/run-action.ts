import { spawn } from 'node:child_process'
import * as fs from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const bundle = path.join(repositoryRoot, 'dist', 'index.js')

export interface ActionRun {
  exitCode: number
  stdout: string
  /** Parsed `GITHUB_OUTPUT` contents. */
  outputs: Record<string, string>
  /** Rendered `GITHUB_STEP_SUMMARY` contents. */
  summary: string
  /** `::error::` annotations, in order. */
  errors: string[]
  warnings: string[]
}

/** Parses the `name<<delimiter` blocks the toolkit writes to GITHUB_OUTPUT. */
export function parseOutputs(content: string): Record<string, string> {
  const outputs: Record<string, string> = {}
  const lines = content.split('\n')

  for (let index = 0; index < lines.length; index++) {
    const match = /^([^<]+)<<(\S+)$/.exec(lines[index] ?? '')
    if (match === null) continue

    const [, name, delimiter] = match as unknown as [string, string, string]
    const value: string[] = []
    index++
    while (index < lines.length && lines[index] !== delimiter) {
      value.push(lines[index] ?? '')
      index++
    }
    outputs[name] = value.join('\n')
  }
  return outputs
}

function annotations(stdout: string, kind: 'error' | 'warning'): string[] {
  return stdout
    .split('\n')
    .filter((line) => line.startsWith(`::${kind}::`))
    .map((line) => line.slice(`::${kind}::`.length))
}

/**
 * Runs the bundled action the way GitHub does: a fresh node process driven
 * entirely by `INPUT_*` environment variables.
 */
export async function runAction(inputs: Record<string, string>): Promise<ActionRun> {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'nexus-push-run-'))
  const outputFile = path.join(workspace, 'outputs.txt')
  const summaryFile = path.join(workspace, 'summary.md')
  await Promise.all([fs.writeFile(outputFile, ''), fs.writeFile(summaryFile, '')])

  const env: NodeJS.ProcessEnv = {
    PATH: process.env['PATH'],
    HOME: process.env['HOME'],
    GITHUB_OUTPUT: outputFile,
    GITHUB_STEP_SUMMARY: summaryFile,
  }
  for (const [name, value] of Object.entries(inputs)) {
    env[`INPUT_${name.toUpperCase()}`] = value
  }

  const chunks: string[] = []
  const exitCode = await new Promise<number>((resolve, reject) => {
    const child = spawn(process.execPath, [bundle], { env, cwd: repositoryRoot })
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => chunks.push(chunk))
    child.stderr.on('data', (chunk: string) => chunks.push(chunk))
    child.on('error', reject)
    child.on('close', (code) => resolve(code ?? 0))
  })

  const stdout = chunks.join('')
  const [outputContent, summary] = await Promise.all([
    fs.readFile(outputFile, 'utf8'),
    fs.readFile(summaryFile, 'utf8'),
  ])
  await fs.rm(workspace, { recursive: true, force: true })

  return {
    exitCode,
    stdout,
    outputs: parseOutputs(outputContent),
    summary,
    errors: annotations(stdout, 'error'),
    warnings: annotations(stdout, 'warning'),
  }
}
