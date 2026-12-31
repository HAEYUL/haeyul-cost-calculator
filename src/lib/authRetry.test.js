import { describe, it, expect, vi } from 'vitest'
import { createClient } from '@supabase/supabase-js'
import { isTemporaryAuthError, withAuthRetry } from './authRetry.js'

const html = (status) => new Response('<!doctype html><html></html>', { status, headers: { 'content-type': 'text/html' } })
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

// 정해둔 응답을 차례로 돌려주는 실제 Supabase 클라이언트
function clientWith(responses) {
  const fetch = vi.fn(async () => responses.shift()())
  const client = createClient('https://example.supabase.co', 'key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch },
  })
  return { client, fetch }
}
const users = () => json(200, { users: [], aud: 'authenticated' })

describe('withAuthRetry', () => {
  it.each([200, 403, 503])('웹페이지(HTML %i)가 오면 다시 시도해서 성공한다', async (status) => {
    const { client, fetch } = clientWith([() => html(status), users])
    const { data, error } = await withAuthRetry(() => client.auth.admin.listUsers(), [0, 0])
    expect(error).toBeNull()
    expect(data.users).toEqual([])
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('계속 안 되면 정해진 횟수만 시도하고 일시적인 오류로 알려준다', async () => {
    const { client, fetch } = clientWith([1, 2, 3, 4].map(() => () => html(403)))
    const { error } = await withAuthRetry(() => client.auth.signInWithPassword({ email: 'a@b.c', password: 'x' }), [0, 0])
    expect(isTemporaryAuthError(error)).toBe(true)
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('비밀번호 틀림처럼 제대로 온 오류는 다시 시도하지 않는다', async () => {
    const { client, fetch } = clientWith([() => json(400, { code: 'invalid_credentials', msg: 'Invalid login credentials' })])
    const { error } = await withAuthRetry(() => client.auth.signInWithPassword({ email: 'a@b.c', password: 'x' }), [0, 0])
    expect(error.message).toBe('Invalid login credentials')
    expect(isTemporaryAuthError(error)).toBe(false)
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})
