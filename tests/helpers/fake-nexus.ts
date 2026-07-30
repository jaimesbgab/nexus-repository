import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

export interface RecordedRequest {
  method: string
  path: string
  authorization: string | undefined
  contentType: string | undefined
  contentLength: string | undefined
}

export interface FakeNexus {
  /** Base URL to hand to the action as `url`. */
  url: string
  repository: string
  /** Stored assets, keyed by repository path. */
  assets: Map<string, Buffer>
  requests: RecordedRequest[]
  /** Queue a number of 503 responses for the next PUTs of a repository path. */
  failNextPuts(repositoryPath: string, times: number): void
  /** Seed an asset, optionally with the timestamp the listing should report. */
  seed(repositoryPath: string, content: string | Buffer, lastModified?: string): void
  close(): Promise<void>
}

export interface FakeNexusOptions {
  /** When set, requests must carry exactly this `Authorization` value. */
  expectedAuthorization?: string
  /** Suppress the `content-length` header on HEAD responses. */
  omitContentLength?: boolean
  /** Report this size on HEAD instead of the stored one. */
  reportedSize?: number
  /** Serve the asset listing in pages of this size. */
  pageSize?: number
  /** Reject the asset listing with 403, as a user without browse rights sees. */
  denyListing?: boolean
  /** Leave `fileSize` and `lastModified` out of the listing, as old Nexus does. */
  sparseListing?: boolean
}

function readBody(request: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    request.on('data', (chunk: Buffer) => chunks.push(chunk))
    request.on('end', () => resolve(Buffer.concat(chunks)))
    request.on('error', reject)
  })
}

/**
 * A stand-in for the parts of Nexus this action uses: `PUT`/`HEAD`/`GET` under
 * `/repository/<name>/`, HTTP Basic or Bearer auth, and 404 for missing assets.
 */
export async function startFakeNexus(options: FakeNexusOptions = {}): Promise<FakeNexus> {
  const repository = 'raw-test'
  const prefix = `/repository/${repository}/`
  const assetsEndpoint = '/service/rest/v1/assets'
  const assets = new Map<string, Buffer>()
  const timestamps = new Map<string, string>()
  const requests: RecordedRequest[] = []
  const failures = new Map<string, number>()

  /** Serves `/service/rest/v1/assets`, paginated the way Nexus does. */
  const listing = (query: URLSearchParams, response: ServerResponse): void => {
    if (options.denyListing === true) {
      response.writeHead(403).end('no browse permission')
      return
    }
    if (query.get('repository') !== repository) {
      response.writeHead(404).end('no such repository')
      return
    }

    const paths = [...assets.keys()].sort()
    const pageSize = options.pageSize ?? paths.length + 1
    const start = Number(query.get('continuationToken') ?? '0')
    const page = paths.slice(start, start + pageSize)
    const next = start + pageSize

    const items = page.map((path) => ({
      downloadUrl: `http://nexus.invalid/repository/${repository}/${path}`,
      path,
      id: path,
      repository,
      format: 'raw',
      ...(options.sparseListing === true
        ? {}
        : {
            fileSize: assets.get(path)?.length ?? 0,
            lastModified: timestamps.get(path) ?? '2026-01-01T00:00:00.000+00:00',
          }),
    }))

    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(
      JSON.stringify({
        items,
        continuationToken: next < paths.length ? String(next) : null,
      }),
    )
  }

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const url = request.url ?? '/'
    const method = request.method ?? 'GET'
    const authorization = request.headers.authorization

    requests.push({
      method,
      path: url,
      authorization,
      contentType: request.headers['content-type'],
      contentLength: request.headers['content-length'],
    })

    if (
      options.expectedAuthorization !== undefined &&
      authorization !== options.expectedAuthorization
    ) {
      await readBody(request)
      response.writeHead(401, { 'content-type': 'text/plain' })
      response.end('unauthorized')
      return
    }

    if (url.startsWith(assetsEndpoint)) {
      await readBody(request)
      listing(new URL(url, 'http://localhost').searchParams, response)
      return
    }

    if (!url.startsWith(prefix)) {
      await readBody(request)
      response.writeHead(404).end('no such repository')
      return
    }

    const repositoryPath = decodeURIComponent(url.slice(prefix.length))

    if (method === 'PUT') {
      const remaining = failures.get(repositoryPath) ?? 0
      if (remaining > 0) {
        failures.set(repositoryPath, remaining - 1)
        await readBody(request)
        response.writeHead(503).end('try again')
        return
      }
      assets.set(repositoryPath, await readBody(request))
      response.writeHead(201).end()
      return
    }

    const stored = assets.get(repositoryPath)
    if (stored === undefined) {
      response.writeHead(404).end(method === 'HEAD' ? undefined : 'not found')
      return
    }

    const size = options.reportedSize ?? stored.length
    const headers = options.omitContentLength === true ? {} : { 'content-length': String(size) }
    response.writeHead(200, headers)
    response.end(method === 'HEAD' ? undefined : stored)
  }

  const server: Server = createServer((request, response) => {
    handle(request, response).catch(() => {
      if (!response.headersSent) response.writeHead(500)
      response.end()
    })
  })

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo

  return {
    url: `http://127.0.0.1:${port}`,
    repository,
    assets,
    requests,
    failNextPuts: (repositoryPath, times) => failures.set(repositoryPath, times),
    seed: (repositoryPath, content, lastModified) => {
      assets.set(repositoryPath, Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8'))
      if (lastModified !== undefined) timestamps.set(repositoryPath, lastModified)
    },
    // Idempotent: tests close in `afterEach` and again when restarting a server
    // with different options, and closing twice must not blow up.
    close: () =>
      new Promise<void>((resolve, reject) => {
        if (!server.listening) {
          resolve()
          return
        }
        server.close((error) => (error ? reject(error) : resolve()))
      }),
  }
}
