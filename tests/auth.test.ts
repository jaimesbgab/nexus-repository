import { describe, expect, it } from 'vitest'
import { resolveCredential } from '../src/auth.js'
import { ActionError } from '../src/errors.js'

const decode = (header: string): string =>
  Buffer.from(header.replace(/^Basic /, ''), 'base64').toString('utf8')

describe('resolveCredential', () => {
  it('uses username and password when given', () => {
    const credential = resolveCredential({ token: '', username: 'deployer', password: 's3cret' })
    expect(credential.mode).toBe('basic')
    expect(decode(credential.header)).toBe('deployer:s3cret')
  })

  it('prefers username and password over token', () => {
    const credential = resolveCredential({
      token: 'ignored',
      username: 'deployer',
      password: 's3cret',
    })
    expect(decode(credential.header)).toBe('deployer:s3cret')
  })

  it('treats a colon-separated token as a user token pair', () => {
    const credential = resolveCredential({ token: 'nameCode:passCode', username: '', password: '' })
    expect(credential.mode).toBe('basic')
    expect(decode(credential.header)).toBe('nameCode:passCode')
  })

  it('keeps a password containing colons intact', () => {
    const credential = resolveCredential({ token: 'user:pa:ss:word', username: '', password: '' })
    expect(decode(credential.header)).toBe('user:pa:ss:word')
  })

  it('passes through the base64 pair from the Nexus user token dialog', () => {
    const encoded = Buffer.from('nameCode:passCode', 'utf8').toString('base64')
    const credential = resolveCredential({ token: encoded, username: '', password: '' })
    expect(credential.mode).toBe('basic-encoded')
    expect(credential.header).toBe(`Basic ${encoded}`)
  })

  it('falls back to bearer for an opaque token', () => {
    const credential = resolveCredential({
      token: '3f2a91c7-0b4d-4e58-9a1c-6d0e2b7f8a34',
      username: '',
      password: '',
    })
    expect(credential.mode).toBe('bearer')
    expect(credential.header).toBe('Bearer 3f2a91c7-0b4d-4e58-9a1c-6d0e2b7f8a34')
  })

  it('does not mistake plain base64-looking text for a credential pair', () => {
    // "deployer" is valid base64 but decodes to bytes without a colon.
    const credential = resolveCredential({ token: 'deployer', username: '', password: '' })
    expect(credential.mode).toBe('bearer')
  })

  it('rejects a password without a username', () => {
    expect(() => resolveCredential({ token: '', username: '', password: 's3cret' })).toThrow(
      /without `username`/,
    )
  })

  it('rejects missing credentials', () => {
    expect(() => resolveCredential({ token: '  ', username: '', password: '' })).toThrow(
      ActionError,
    )
  })
})
