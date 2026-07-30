import { createReadStream, createWriteStream } from 'node:fs'
import * as fs from 'node:fs/promises'
import type { OutgoingHttpHeaders } from 'node:http'
import * as nodePath from 'node:path'
import { pipeline } from 'node:stream/promises'
import { HttpClient } from '@actions/http-client'
import type { HttpClientResponse } from '@actions/http-client'
import { ActionError, RetryableError } from './errors.js'
import { encodeRepositoryPath } from './paths.js'

const USER_AGENT = 'nexus-repository'

/** How many characters of a Nexus error body to surface in a message. */
const BODY_EXCERPT = 500

/** Refuse to page forever if a server keeps handing back continuation tokens. */
const MAX_PAGES = 1000

export interface NexusClientOptions {
  /** Root of the Nexus service, used for the REST API. */
  serviceUrl: string
  /** Content URL of the repository, e.g. `https://nexus.example.com/repository/raw`. */
  repositoryUrl: string
  /** Repository name, as the REST API wants it. */
  repository: string
  /** Ready-made `Authorization` header value. */
  authorization: string
  /** Socket inactivity timeout in ms; `0` disables it. */
  timeoutMs: number
  insecure: boolean
}

export interface RemoteAsset {
  exists: boolean
  /** Size reported by Nexus, or `null` when it did not send one. */
  size: number | null
}

export interface ListedAsset {
  /** Path inside the repository. */
  path: string
  /** Size reported by the REST API, or `null` when it did not report one. */
  size: number | null
  /** ISO timestamp Nexus last saw the asset change, or `null` if unreported. */
  lastModified: string | null
}

interface AssetsPage {
  items?: { path?: unknown; fileSize?: unknown; lastModified?: unknown; blobCreated?: unknown }[]
  continuationToken?: unknown
}

function excerpt(body: string): string {
  const text = body.trim().replace(/\s+/g, ' ')
  if (text === '') return ''
  return text.length > BODY_EXCERPT ? `${text.slice(0, BODY_EXCERPT)}…` : text
}

function withBody(message: string, body: string): string {
  const detail = excerpt(body)
  return detail === '' ? message : `${message} — ${detail}`
}

/**
 * Turns a socket-level failure into either a retryable error or a fatal one.
 * DNS and TLS problems are configuration mistakes; asking again will not help.
 */
function translateNetworkError(error: unknown, url: string): Error {
  const code = (error as NodeJS.ErrnoException | undefined)?.code ?? ''
  const message = error instanceof Error ? error.message : String(error)

  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return new ActionError(
      `Cannot resolve the Nexus host for ${url}`,
      'Check `url` for typos, and that the runner can reach the host.',
    )
  }
  if (
    code.startsWith('CERT_') ||
    code.startsWith('DEPTH_ZERO') ||
    code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
    code === 'SELF_SIGNED_CERT_IN_CHAIN'
  ) {
    return new ActionError(
      `TLS verification failed for ${url}: ${message}`,
      'Point NODE_EXTRA_CA_CERTS at your CA bundle, or set `insecure: true` if you accept the risk.',
    )
  }
  return new RetryableError(`Request to ${url} failed: ${message}`, error)
}

export class NexusClient {
  private readonly http: HttpClient

  constructor(private readonly options: NexusClientOptions) {
    this.http = new HttpClient(USER_AGENT, [], {
      socketTimeout: options.timeoutMs > 0 ? options.timeoutMs : undefined,
      ignoreSslError: options.insecure,
      // Retrying is handled by withRetry, which also knows about read streams.
      allowRetries: false,
      keepAlive: true,
    })
  }

  /** Absolute URL of a repository path. */
  urlFor(repositoryPath: string): string {
    return `${this.options.repositoryUrl}/${encodeRepositoryPath(repositoryPath)}`
  }

  private headers(extra: OutgoingHttpHeaders = {}): OutgoingHttpHeaders {
    return { authorization: this.options.authorization, ...extra }
  }

  /** Looks up an asset without downloading it. */
  async stat(repositoryPath: string): Promise<RemoteAsset> {
    const url = this.urlFor(repositoryPath)

    let response: HttpClientResponse
    try {
      response = await this.http.head(url, this.headers())
    } catch (error) {
      throw translateNetworkError(error, url)
    }
    const body = await response.readBody()
    const status = response.message.statusCode ?? 0

    if (status === 404) return { exists: false, size: null }
    if (status >= 200 && status < 300) {
      const length = Number(response.message.headers['content-length'])
      return { exists: true, size: Number.isFinite(length) ? length : null }
    }
    throw this.describeFailure(status, repositoryPath, body, 'HEAD')
  }

  /** Uploads one file with `PUT`, creating any missing parent directories. */
  async upload(
    localPath: string,
    repositoryPath: string,
    contentType: string,
    size: number,
  ): Promise<void> {
    const url = this.urlFor(repositoryPath)
    const stream = createReadStream(localPath)

    let response: HttpClientResponse
    try {
      response = await this.http.sendStream(
        'PUT',
        url,
        stream,
        this.headers({ 'content-type': contentType, 'content-length': size }),
      )
    } catch (error) {
      stream.destroy()
      throw translateNetworkError(error, url)
    }

    const body = await response.readBody()
    const status = response.message.statusCode ?? 0
    if (status >= 200 && status < 300) return

    throw this.describeFailure(status, repositoryPath, body, 'PUT')
  }

  /**
   * Every asset in the repository, via the REST API.
   *
   * Nexus has no server-side glob, so pulling with a wildcard means listing and
   * filtering here. The `downloadUrl` each item carries is deliberately ignored:
   * it is built from the server's own Base URL setting, which is often wrong.
   */
  async listAssets(): Promise<ListedAsset[]> {
    const endpoint = `${this.options.serviceUrl}/service/rest/v1/assets`
    const query = `repository=${encodeURIComponent(this.options.repository)}`
    const assets: ListedAsset[] = []
    const seenTokens = new Set<string>()

    let token: string | undefined
    for (let page = 0; page < MAX_PAGES; page++) {
      const url =
        token === undefined
          ? `${endpoint}?${query}`
          : `${endpoint}?${query}&continuationToken=${encodeURIComponent(token)}`

      let response: HttpClientResponse
      try {
        response = await this.http.get(url, this.headers({ accept: 'application/json' }))
      } catch (error) {
        throw translateNetworkError(error, url)
      }

      const body = await response.readBody()
      const status = response.message.statusCode ?? 0

      if (status === 403) {
        throw new ActionError(
          `Not allowed to list ${this.options.repository} (403).`,
          'Downloading with a wildcard needs the `nx-repository-view-raw-<repository>-browse` and `-read` privileges. Naming exact paths in `files` avoids the listing entirely.',
        )
      }
      if (status < 200 || status >= 300) {
        throw this.describeFailure(status, this.options.repository, body, 'GET assets of')
      }

      let page_: AssetsPage
      try {
        page_ = JSON.parse(body) as AssetsPage
      } catch {
        throw new ActionError(
          `The asset listing for ${this.options.repository} was not valid JSON.`,
        )
      }

      for (const item of page_.items ?? []) {
        if (typeof item.path !== 'string') continue

        const stamp = typeof item.lastModified === 'string' ? item.lastModified : item.blobCreated
        assets.push({
          path: item.path.replace(/^\/+/, ''),
          size: typeof item.fileSize === 'number' ? item.fileSize : null,
          lastModified: typeof stamp === 'string' ? stamp : null,
        })
      }

      const next = page_.continuationToken
      if (typeof next !== 'string' || next === '') return assets
      if (seenTokens.has(next)) {
        throw new ActionError(
          `Nexus repeated a continuation token while listing ${this.options.repository}.`,
        )
      }
      seenTokens.add(next)
      token = next
    }

    throw new ActionError(
      `Listing ${this.options.repository} did not finish within ${MAX_PAGES} pages.`,
    )
  }

  /**
   * Downloads one asset to `localPath`.
   *
   * The body goes to a `.part` file that is renamed once it is complete, so an
   * interrupted download never leaves a truncated file where a valid one is
   * expected. Returns the number of bytes written.
   */
  async download(repositoryPath: string, localPath: string): Promise<number> {
    const url = this.urlFor(repositoryPath)

    let response: HttpClientResponse
    try {
      response = await this.http.get(url, this.headers())
    } catch (error) {
      throw translateNetworkError(error, url)
    }

    const status = response.message.statusCode ?? 0
    if (status === 404) {
      await response.readBody()
      throw new ActionError(`${repositoryPath} does not exist in ${this.options.repository}.`)
    }
    if (status < 200 || status >= 300) {
      throw this.describeFailure(status, repositoryPath, await response.readBody(), 'GET')
    }

    await fs.mkdir(nodePath.dirname(localPath), { recursive: true })
    const partial = `${localPath}.part`

    try {
      await pipeline(response.message, createWriteStream(partial))
    } catch (error) {
      await fs.rm(partial, { force: true })
      const message = error instanceof Error ? error.message : String(error)
      throw new RetryableError(`Downloading ${repositoryPath} failed: ${message}`, error)
    }

    const { size } = await fs.stat(partial)
    await fs.rename(partial, localPath)
    return size
  }

  /** Frees the keep-alive agent. Safe to call more than once. */
  dispose(): void {
    this.http.dispose()
  }

  private describeFailure(
    status: number,
    repositoryPath: string,
    body: string,
    verb: string,
  ): Error {
    const target = `${verb} ${repositoryPath}`

    switch (status) {
      case 401:
        return new ActionError(
          `Nexus rejected the credentials (401) on ${target}.`,
          'Check `token` — for a Nexus user token use `nameCode:passCode`, not your login password.',
        )
      case 403:
        return new ActionError(
          `The account is authenticated but not allowed to write there (403) on ${target}.`,
          'Grant the user the `nx-repository-view-raw-<repository>-add` and `-edit` privileges.',
        )
      case 404:
        return new ActionError(
          `Nexus returned 404 for ${target}.`,
          'Check that `repository` exists, is a raw (hosted) repository, and that `url` points at the Nexus root.',
        )
      case 405:
        return new ActionError(
          `Nexus does not accept uploads there (405) on ${target}.`,
          'Uploads only work against hosted repositories — group and proxy repositories are read-only.',
        )
      case 400:
        return new ActionError(withBody(`Nexus rejected the request (400) on ${target}.`, body))
      case 413:
        return new ActionError(
          `The asset is larger than Nexus or its reverse proxy accepts (413) on ${target}.`,
          'Raise `client_max_body_size` (nginx) or the equivalent limit in front of Nexus.',
        )
      default:
        break
    }

    if (status === 408 || status === 429 || status >= 500) {
      return new RetryableError(withBody(`Nexus returned ${status} on ${target}.`, body))
    }
    return new ActionError(withBody(`Unexpected response ${status} on ${target}.`, body))
  }
}
