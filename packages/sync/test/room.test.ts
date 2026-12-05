import { describe, expect, it } from 'vitest'
import { isValidRoom, resolveRelayUrl } from '../src/index'

describe('isValidRoom', () => {
  it.each(['demo', 'my-team', 'a.b_c-1', 'A', 'x'.repeat(64)])('accepts %s', (room) => {
    expect(isValidRoom(room)).toBe(true)
  })

  it.each([
    '',
    'x'.repeat(65),
    'x'.repeat(300), // longer than a file name the relay could create
    '.',
    '..',
    '../etc',
    'a/b',
    'a\\b',
    'with space',
    'tab\t',
    'percent%20',
    'quote"',
    'nul\0byte',
    'émoji',
    '✓',
  ])('rejects %j', (room) => {
    expect(isValidRoom(room)).toBe(false)
  })
})

describe('resolveRelayUrl', () => {
  it('uses plain ws on an http page and wss on an https page', () => {
    expect(resolveRelayUrl({ protocol: 'http:', hostname: 'localhost' })).toBe('ws://localhost:1234')
    expect(resolveRelayUrl({ protocol: 'https:', hostname: 'edit.example.com' })).toBe('wss://edit.example.com:1234')
  })

  it('the configured URL wins, for example a relay behind a reverse proxy', () => {
    const page = { protocol: 'https:', hostname: 'edit.example.com' }
    expect(resolveRelayUrl(page, 'wss://edit.example.com/relay')).toBe('wss://edit.example.com/relay')
  })

  it('an empty setting falls back to the default', () => {
    expect(resolveRelayUrl({ protocol: 'http:', hostname: '10.0.0.5' }, '')).toBe('ws://10.0.0.5:1234')
  })
})
