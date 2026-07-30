import { ActionError } from './errors.js'
import { createMatcher } from './match.js'
import type { ListedAsset } from './nexus.js'

export type LatestBy = 'modified' | 'name'

export interface SelectOptions {
  /** `files`-style glob patterns; empty means "everything". */
  patterns: readonly string[]
  /** Repository path prefix every asset must sit under; empty means "anywhere". */
  prefix: string
  /** Regular expression the path must match; empty means "no extra filter". */
  match: string
  /** Keep only the newest version group. */
  latest: boolean
  latestBy: LatestBy
}

/** Compares strings so `1.10.0` sorts above `1.9.0`. */
export function compareNatural(left: string, right: string): number {
  const chunks = (value: string): (string | number)[] =>
    value
      .split(/(\d+)/)
      .filter((part) => part !== '')
      .map((part) => (/^\d+$/.test(part) ? Number(part) : part))

  const a = chunks(left)
  const b = chunks(right)

  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const x = a[index]
    const y = b[index]
    if (x === undefined) return -1
    if (y === undefined) return 1

    if (typeof x === 'number' && typeof y === 'number') {
      if (x !== y) return x - y
      continue
    }
    const comparison = String(x).localeCompare(String(y))
    if (comparison !== 0) return comparison
  }
  return 0
}

/** True when `path` is `prefix` itself or sits below it. */
export function underPrefix(path: string, prefix: string): boolean {
  return prefix === '' || path === prefix || path.startsWith(`${prefix}/`)
}

/**
 * The part of a path that identifies its version group: the first segment
 * below `prefix`. Assets sitting directly under the prefix are their own group,
 * so `latest` picks the newest single file in that case.
 */
export function versionGroup(path: string, prefix: string): string {
  const rest = prefix === '' ? path : path.slice(prefix.length + 1)
  const slash = rest.indexOf('/')
  return slash === -1 ? rest : rest.slice(0, slash)
}

function newest(assets: readonly ListedAsset[]): number {
  let value = 0
  for (const asset of assets) {
    const stamp = asset.lastModified === null ? 0 : Date.parse(asset.lastModified)
    if (Number.isFinite(stamp) && stamp > value) value = stamp
  }
  return value
}

/** Keeps only the assets belonging to the newest version group. */
export function keepLatest(
  assets: readonly ListedAsset[],
  prefix: string,
  latestBy: LatestBy,
): ListedAsset[] {
  if (assets.length === 0) return []

  const groups = new Map<string, ListedAsset[]>()
  for (const asset of assets) {
    const key = versionGroup(asset.path, prefix)
    const bucket = groups.get(key)
    if (bucket === undefined) groups.set(key, [asset])
    else bucket.push(asset)
  }

  const ranked = [...groups.entries()].sort(([leftName, left], [rightName, right]) => {
    if (latestBy === 'name') return compareNatural(leftName, rightName)

    const difference = newest(left) - newest(right)
    // Timestamps tie when Nexus reports none; fall back to the version name.
    return difference !== 0 ? difference : compareNatural(leftName, rightName)
  })

  return ranked[ranked.length - 1]?.[1] ?? []
}

/**
 * `prefix/<group>` when every asset lives inside one version directory.
 *
 * `latest` is used to fetch "the newest build", and the local layout should not
 * change every time the version does — so the version directory is stripped
 * from the local paths. Returns null when the group is not a directory (assets
 * sitting straight under the prefix), leaving those paths untouched.
 */
export function latestGroupRoot(assets: readonly ListedAsset[], prefix: string): string | null {
  const first = assets[0]
  if (first === undefined) return null

  const group = versionGroup(first.path, prefix)
  if (group === '') return null

  const root = prefix === '' ? group : `${prefix}/${group}`
  return assets.every((asset) => asset.path.startsWith(`${root}/`)) ? root : null
}

/** Applies every pull filter, in the order a reader would expect. */
export function selectAssets(
  assets: readonly ListedAsset[],
  options: SelectOptions,
): ListedAsset[] {
  let selected = assets.filter((asset) => underPrefix(asset.path, options.prefix))

  if (options.patterns.length > 0) {
    const matcher = createMatcher(options.patterns)
    selected = selected.filter((asset) => matcher.matches(asset.path))
  }

  if (options.match !== '') {
    let expression: RegExp
    try {
      expression = new RegExp(options.match)
    } catch (error) {
      throw new ActionError(
        `\`match\` is not a valid regular expression: ${options.match}`,
        error instanceof Error ? error.message : undefined,
      )
    }
    selected = selected.filter((asset) => expression.test(asset.path))
  }

  if (options.latest) {
    selected = keepLatest(selected, options.prefix, options.latestBy)
  }

  return selected.sort((left, right) => left.path.localeCompare(right.path))
}
