/**
 * Extension to content type map. Deliberately small: Nexus stores raw assets
 * verbatim, so the content type only affects what browsers do when someone
 * clicks the asset in the UI.
 */
const CONTENT_TYPES = new Map<string, string>(
  Object.entries({
    '7z': 'application/x-7z-compressed',
    aab: 'application/octet-stream',
    apk: 'application/vnd.android.package-archive',
    asc: 'text/plain',
    bin: 'application/octet-stream',
    bz2: 'application/x-bzip2',
    css: 'text/css',
    csv: 'text/csv',
    deb: 'application/vnd.debian.binary-package',
    dmg: 'application/x-apple-diskimage',
    exe: 'application/vnd.microsoft.portable-executable',
    gz: 'application/gzip',
    htm: 'text/html',
    html: 'text/html',
    ipa: 'application/octet-stream',
    iso: 'application/x-iso9660-image',
    jar: 'application/java-archive',
    js: 'text/javascript',
    json: 'application/json',
    jpeg: 'image/jpeg',
    jpg: 'image/jpeg',
    log: 'text/plain',
    map: 'application/json',
    md: 'text/markdown',
    md5: 'text/plain',
    msi: 'application/x-msi',
    nupkg: 'application/octet-stream',
    pdf: 'application/pdf',
    png: 'image/png',
    rpm: 'application/x-rpm',
    sha1: 'text/plain',
    sha256: 'text/plain',
    sha512: 'text/plain',
    sig: 'application/pgp-signature',
    so: 'application/octet-stream',
    svg: 'image/svg+xml',
    tar: 'application/x-tar',
    tgz: 'application/gzip',
    txt: 'text/plain',
    war: 'application/java-archive',
    whl: 'application/octet-stream',
    xml: 'application/xml',
    xz: 'application/x-xz',
    yaml: 'application/yaml',
    yml: 'application/yaml',
    zip: 'application/zip',
  }),
)

export const DEFAULT_CONTENT_TYPE = 'application/octet-stream'

/** Guesses a content type from a file name. */
export function contentTypeFor(fileName: string): string {
  const lower = fileName.toLowerCase()
  if (lower.endsWith('.tar.gz')) return 'application/gzip'
  if (lower.endsWith('.tar.bz2')) return 'application/x-bzip2'
  if (lower.endsWith('.tar.xz')) return 'application/x-xz'

  const dot = lower.lastIndexOf('.')
  if (dot <= 0 || dot === lower.length - 1) return DEFAULT_CONTENT_TYPE
  return CONTENT_TYPES.get(lower.slice(dot + 1)) ?? DEFAULT_CONTENT_TYPE
}
