import { describe, expect, it } from 'vitest'
import { tokenFromHash } from '../src/index'

describe('tokenFromHash', () => {
  it('reads the token from a link fragment', () => {
    expect(tokenFromHash('#token=abc_DEF-1.ghi_JKL-2')).toBe('abc_DEF-1.ghi_JKL-2')
    expect(tokenFromHash('token=abc.def')).toBe('abc.def')
    expect(tokenFromHash('#x=1&token=abc.def')).toBe('abc.def')
  })

  it.each(['', '#', '#token=', '#other=abc.def', '#token=nodot', '#token=a.b.c', '#token=a b.c', '#token=<script>.x', `#token=${'a'.repeat(600)}.${'b'.repeat(600)}`])(
    'ignores %j',
    (hash) => expect(tokenFromHash(hash)).toBeNull(),
  )
})
