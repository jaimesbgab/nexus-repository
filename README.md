# nexus-repository

A GitHub Action that uploads files to, and downloads files from, a **Sonatype
Nexus raw (hosted) repository**.

Give it a URL, a token and a repository name:

```yaml
# Upload
- uses: your-org/nexus-repository@v1
  with:
    url: ${{ vars.NEXUS_URL }}
    repository: my-raw-repo
    token: ${{ secrets.NEXUS_TOKEN }}
    files: dist/**

# Download
- uses: your-org/nexus-repository@v1
  with:
    mode: pull
    url: ${{ vars.NEXUS_URL }}
    repository: my-raw-repo
    token: ${{ secrets.NEXUS_TOKEN }}
    files: myapp/1.2.3/**
    destination: ./downloaded
```

The first uploads everything under `dist/` to the root of the repository,
keeping the directory structure below `dist/`. The second pulls it back. Nothing
else is required.

## Contents

- [Uploading](#uploading)
- [Downloading](#downloading)
- [Authentication](#authentication)
- [Inputs](#inputs)
- [Outputs](#outputs)
- [How paths are built](#how-paths-are-built)
- [Troubleshooting](#troubleshooting)
- [Development](#development)

## Uploading

All examples assume `NEXUS_URL` is a repository variable holding your Nexus base
URL (for example `https://nexus.example.com`) and `NEXUS_TOKEN` is a secret.

**One file, into a versioned folder**

```yaml
- uses: your-org/nexus-repository@v1
  with:
    url: ${{ vars.NEXUS_URL }}
    repository: my-raw-repo
    token: ${{ secrets.NEXUS_TOKEN }}
    files: build/app.zip
    destination: myapp/${{ github.ref_name }}
```

→ `…/repository/my-raw-repo/myapp/v1.2.3/app.zip`

**A whole folder, excluding source maps**

```yaml
- uses: your-org/nexus-repository@v1
  with:
    url: ${{ vars.NEXUS_URL }}
    repository: my-raw-repo
    token: ${{ secrets.NEXUS_TOKEN }}
    destination: web/${{ github.sha }}
    files: |
      dist/**
      !**/*.map
```

**Sign in with a username and password instead of a token**

```yaml
- uses: your-org/nexus-repository@v1
  with:
    url: ${{ vars.NEXUS_URL }}
    repository: my-raw-repo
    username: ${{ secrets.NEXUS_USER }}
    password: ${{ secrets.NEXUS_PASSWORD }}
    files: dist/**
    destination: myapp/1.0.0
```

The same credential also works as a single value — `token: user:password` — which
is handy when the whole thing is already stored in one secret:

```yaml
- uses: your-org/nexus-repository@v1
  with:
    url: ${{ vars.NEXUS_URL }}
    repository: my-raw-repo
    token: ${{ secrets.NEXUS_USER }}:${{ secrets.NEXUS_PASSWORD }}
    files: dist/**
```

**Rename a single artifact on the way up**

```yaml
- uses: your-org/nexus-repository@v1
  with:
    url: ${{ vars.NEXUS_URL }}
    repository: my-raw-repo
    token: ${{ secrets.NEXUS_TOKEN }}
    files: target/app-*.jar
    destination: releases
    filename: app-latest.jar
```

**Never overwrite an existing release**

```yaml
- uses: your-org/nexus-repository@v1
  with:
    url: ${{ vars.NEXUS_URL }}
    repository: my-raw-repo
    token: ${{ secrets.NEXUS_TOKEN }}
    files: dist/**
    destination: myapp/${{ github.ref_name }}
    if-exists: fail
```

Existence is checked for every file _before_ the first upload, so a collision
leaves the repository untouched instead of stopping half way.

**Use the resulting URLs in a later step**

```yaml
- uses: your-org/nexus-repository@v1
  id: push
  with:
    url: ${{ vars.NEXUS_URL }}
    repository: my-raw-repo
    token: ${{ secrets.NEXUS_TOKEN }}
    files: dist/**
    destination: myapp/1.0.0

- run: |
    echo "Uploaded ${{ steps.push.outputs.count }} files:"
    echo "${{ steps.push.outputs.urls }}"
```

**Check what would happen, without uploading**

```yaml
- uses: your-org/nexus-repository@v1
  with:
    url: ${{ vars.NEXUS_URL }}
    repository: my-raw-repo
    token: ${{ secrets.NEXUS_TOKEN }}
    files: dist/**
    dry-run: true
```

## Downloading

Set `mode: pull`. `files` then means repository paths, and `destination` is the
local directory to write into.

**Everything from one version**

```yaml
- uses: your-org/nexus-repository@v1
  with:
    mode: pull
    url: ${{ vars.NEXUS_URL }}
    repository: my-raw-repo
    token: ${{ secrets.NEXUS_TOKEN }}
    files: myapp/1.2.3/**
    destination: ./downloaded
```

→ `myapp/1.2.3/bin/app.zip` lands at `./downloaded/bin/app.zip`.

**The newest version, whatever it is**

```yaml
- uses: your-org/nexus-repository@v1
  with:
    mode: pull
    url: ${{ vars.NEXUS_URL }}
    repository: my-raw-repo
    token: ${{ secrets.NEXUS_TOKEN }}
    prefix: myapp
    latest: true
    destination: ./downloaded
```

`latest` keeps the newest **version group** — the distinct path segment directly
below `prefix`. With `myapp/1.9.0/…` and `myapp/1.10.0/…` in the repository you
get every file of `1.10.0`, and the version directory is dropped from the local
paths so `./downloaded/app.zip` is stable from release to release.

Ranking is by name by default, compared so that `1.10.0` beats `1.9.0`. That is
deliberate: it does not care when anything was uploaded, so re-publishing an old
hotfix cannot make it "the latest". If your version folders are commit SHAs or
branch names, which do not sort meaningfully, use `latest-by: modified` to rank
by the timestamp Nexus reports instead.

**Narrowing what gets pulled**

| Input    | Effect                                                               |
| -------- | -------------------------------------------------------------------- |
| `files`  | Glob patterns over repository paths. `!` excludes.                   |
| `prefix` | Only look under this repository path. Also the default strip prefix. |
| `match`  | A regular expression the repository path must match.                 |
| `latest` | Keep only the newest version group.                                  |

They combine, applied in that order:

```yaml
- uses: your-org/nexus-repository@v1
  with:
    mode: pull
    url: ${{ vars.NEXUS_URL }}
    repository: my-raw-repo
    token: ${{ secrets.NEXUS_TOKEN }}
    prefix: myapp
    match: '\.(zip|jar)$'
    latest: true
    destination: ./downloaded
```

**Grab one exact file**

```yaml
- uses: your-org/nexus-repository@v1
  with:
    mode: pull
    url: ${{ vars.NEXUS_URL }}
    repository: my-raw-repo
    token: ${{ secrets.NEXUS_TOKEN }}
    files: myapp/1.2.3/app.zip
    destination: ./downloaded
    filename: app.zip
```

Naming exact paths — no wildcard, no `prefix`, `match` or `latest` — fetches
them directly and never calls the REST API, so it works for accounts that can
read the repository but not browse it.

> Wildcards do need to list the repository, which requires the
> `nx-repository-view-raw-<repository>-browse` and `-read` privileges.

Downloads are written to a `.part` file and renamed once complete, so an
interrupted run never leaves a truncated file behind.

## Authentication

Nexus authenticates raw uploads with HTTP Basic. `token` accepts every shape the
Nexus UI hands out, so you can paste whichever you have:

| What you have                                           | What to pass                      |
| ------------------------------------------------------- | --------------------------------- |
| A Nexus **user token** (name code + pass code)          | `token: nameCode:passCode`        |
| The **base64** blob from the user token dialog          | `token: bmFtZUNvZGU6cGFzc0NvZGU=` |
| A username and password                                 | `token: user:password`            |
| A username and password you would rather keep apart     | `username:` + `password:`         |
| A bearer token issued by an SSO proxy in front of Nexus | `token: <the token>`              |

Always store it as a repository or organisation secret — never inline. The action
masks the value in the log before it does anything else.

> **A NuGet API Key will not work.** Nexus only accepts it on NuGet-format
> endpoints; a raw upload with it returns `401`. Create a user token instead
> (_Nexus → your account → Access user token_) or use a service account's
> username and password.

The account needs these privileges on the target repository:

- `nx-repository-view-raw-<repository>-add`
- `nx-repository-view-raw-<repository>-edit` (only to overwrite existing assets)

## Inputs

Only the first four matter for normal use.

| Input               | Default      | Description                                                                                                                        |
| ------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `mode`              | `push`       | `push` to upload, `pull` to download.                                                                                              |
| `url`               | —            | Nexus base URL, e.g. `https://nexus.example.com`. A full `…/repository/<name>` URL is accepted too. Alias: `nexus-url`.            |
| `repository`        | **required** | Raw (hosted) repository name.                                                                                                      |
| `token`             | —            | Credential — see [Authentication](#authentication).                                                                                |
| `files`             | —            | One path or glob per line, `**` supported, `!` excludes. Local paths when pushing, repository paths when pulling. Alias: `source`. |
| `destination`       | see note     | Repository directory when pushing (default: repo root); local directory when pulling (default: `.`).                               |
| `username`          | —            | Username, if you would rather not use `token`.                                                                                     |
| `password`          | —            | Password or user token pass code, paired with `username`.                                                                          |
| `filename`          | —            | Override the transferred file name. Only valid when exactly one file matches.                                                      |
| `strip-prefix`      | derived      | Path prefix to drop when building target paths. See [How paths are built](#how-paths-are-built).                                   |
| `flatten`           | `false`      | Put everything straight into `destination`, discarding directories.                                                                |
| `if-exists`         | `overwrite`  | `overwrite`, `skip` or `fail` when the target already exists.                                                                      |
| `verify`            | `true`       | Check the transferred size afterwards, and fail on a mismatch.                                                                     |
| `concurrency`       | `4`          | Parallel transfers, 1–16.                                                                                                          |
| `retries`           | `3`          | Retry attempts for network errors and `5xx`/`408`/`429`. Never retries `4xx`.                                                      |
| `retry-delay`       | `3`          | Seconds before the first retry; doubles each attempt.                                                                              |
| `timeout`           | `120`        | Socket inactivity timeout in seconds per request. `0` disables it.                                                                 |
| `working-directory` | `.`          | Directory local paths resolve against.                                                                                             |
| `fail-if-empty`     | `true`       | Fail when nothing matches.                                                                                                         |
| `insecure`          | `false`      | Skip TLS verification. Prefer `NODE_EXTRA_CA_CERTS` — see [Troubleshooting](#troubleshooting).                                     |
| `dry-run`           | `false`      | Log what would be transferred and stop.                                                                                            |
| `summary`           | `true`       | Append a table of transferred assets to the job summary.                                                                           |

Push only:

| Input          | Default | Description                                                               |
| -------------- | ------- | ------------------------------------------------------------------------- |
| `content-type` | `auto`  | Content type for every upload. `auto` derives it from the file extension. |

Pull only:

| Input       | Default | Description                                                                         |
| ----------- | ------- | ----------------------------------------------------------------------------------- |
| `prefix`    | —       | Only consider assets under this repository path.                                    |
| `match`     | —       | Regular expression the repository path must match.                                  |
| `latest`    | `false` | Keep only the newest version group. See [Downloading](#downloading).                |
| `latest-by` | `name`  | How `latest` ranks groups: `name` (1.10.0 > 1.9.0) or `modified` (Nexus timestamp). |

## Outputs

| Output        | Description                                                      |
| ------------- | ---------------------------------------------------------------- |
| `count`       | Number of assets transferred.                                    |
| `skipped`     | Number skipped because they already existed (`if-exists: skip`). |
| `base-url`    | Repository URL the assets were transferred to or from.           |
| `urls`        | Newline-separated URLs of the transferred assets.                |
| `paths`       | Newline-separated repository paths of the transferred assets.    |
| `local-paths` | Newline-separated local paths written. Pull only.                |

## How paths are built

A target path is `destination` + the file's path relative to a **root**, which
is stripped. The root is derived unless you set `strip-prefix`.

**Pushing** — the root is the deepest directory shared by your `files` patterns,
the same rule `actions/upload-artifact` uses. Given `dist/app.js` and
`dist/lib/core.js`:

| `files`                     | `destination` | Result                                      |
| --------------------------- | ------------- | ------------------------------------------- |
| `dist/**`                   | —             | `app.js`, `lib/core.js`                     |
| `dist/**`                   | `web/1.0.0`   | `web/1.0.0/app.js`, `web/1.0.0/lib/core.js` |
| `dist/app.js`               | `web`         | `web/app.js`                                |
| `dist/**` + `flatten: true` | `web`         | `web/app.js`, `web/core.js`                 |

**Pulling** — the root is `prefix`, or the literal part of the `files` patterns.
With `latest`, the chosen version directory is stripped too. Given
`myapp/1.2.3/app.js` in the repository:

| Inputs                           | Written to                   |
| -------------------------------- | ---------------------------- |
| `files: myapp/1.2.3/**`          | `<destination>/app.js`       |
| `files: myapp/**`                | `<destination>/1.2.3/app.js` |
| `prefix: myapp` + `latest: true` | `<destination>/app.js`       |
| `prefix: myapp`                  | `<destination>/1.2.3/app.js` |

Two files that would land on the same target path is an error, not a silent
overwrite. When pulling, a repository path that would escape `destination` is
refused.

## Troubleshooting

| Symptom                   | Cause and fix                                                                                                                                        |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `401`                     | Wrong credential, or a NuGet API Key. Use a user token (`nameCode:passCode`) or username and password.                                               |
| `403` when pushing        | Authenticated but missing the `…-add` / `…-edit` privilege on the repository.                                                                        |
| `403` when pulling        | Missing the `…-browse` / `…-read` privilege. Naming exact paths in `files` avoids the listing that needs `browse`.                                   |
| `404`                     | `repository` does not exist, or `url` is missing a sub-path. Use the URL you browse Nexus with — if that is `https://host/nexus`, pass exactly that. |
| `405`                     | The target is a group or proxy repository. Uploads only work against **hosted** repositories.                                                        |
| `413`                     | A reverse proxy in front of Nexus caps the body size. Raise nginx's `client_max_body_size`.                                                          |
| `TLS verification failed` | Internal CA. Set `NODE_EXTRA_CA_CERTS: /path/to/ca.pem` in the step's `env:`, or `insecure: true` if you accept the risk.                            |
| Nothing matched           | `files` is resolved against `working-directory`. Run once with `dry-run: true` to see what the patterns expand to.                                   |

Nexus's own **Base URL** setting is sometimes wrong, which makes the REST API
report repository URLs that do not resolve. This action ignores it and only uses
the `url` you pass — so if Nexus is served from a sub-path, include it.

## Development

```bash
npm ci
npm test          # builds dist/, then runs unit + end-to-end tests
npm run all       # format check, lint, typecheck, test, build
```

The action is TypeScript in `src/`, bundled by esbuild into the single
`dist/index.js` file GitHub executes. **`dist/` is committed and is what actually
runs** — always `npm run build` (or `npm test`, which builds first) and commit the
result, otherwise your change has no effect on consumers.

To try it against a real Nexus, run the **Manual Nexus test** workflow from the
Actions tab. It uploads one UUID-named file, downloads it back to compare it byte
for byte, and deletes it again. Set the `NEXUS_URL` variable and either a
`NEXUS_TOKEN` secret or `NEXUS_USER` + `NEXUS_PASSWORD` first.

| Path                 | Role                                                   |
| -------------------- | ------------------------------------------------------ |
| `src/inputs.ts`      | Reads and validates every input                        |
| `src/auth.ts`        | Turns a token into an `Authorization` header           |
| `src/nexus.ts`       | HTTP client: upload, download, list, error translation |
| `src/files.ts`       | Expands local globs for pushing                        |
| `src/match.ts`       | Glob matching over repository paths, for pulling       |
| `src/select.ts`      | `prefix` / `match` / `latest` filtering                |
| `src/upload.ts`      | Push: preflight, concurrency, verification             |
| `src/download.ts`    | Pull: planning, concurrency, verification              |
| `src/retry.ts`       | Backoff for transient failures only                    |
| `tests/e2e.test.ts`  | Runs the real bundle against a fake Nexus, pushing     |
| `tests/pull.test.ts` | Runs the real bundle against a fake Nexus, pulling     |

`tests/helpers/fake-nexus.ts` implements the subset of Nexus the action talks
to — content `PUT`/`GET`/`HEAD` plus the paginated assets API — so the
end-to-end tests need no server and no credentials.

## License

MIT — see [LICENSE](LICENSE).
