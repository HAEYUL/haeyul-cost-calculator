import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'

// 가짜 Supabase: 관리자 비밀번호는 맞고, 인증 서버 응답만 바꿔 본다.
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const html = () => new Response('<!doctype html><html></html>', { status: 403, headers: { 'content-type': 'text/html' } })

function fakeRes() {
  const res = { statusCode: null, body: null }
  res.status = (code) => ((res.statusCode = code), res)
  res.json = (body) => ((res.body = body), res)
  return res
}

let htmlCount
let calls
let handler

beforeEach(async () => {
  vi.resetModules()
  vi.stubEnv('SUPABASE_URL', 'https://example.supabase.co')
  vi.stubEnv('SUPABASE_ANON_KEY', 'anon')
  vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'service')
  vi.stubEnv('STORE_AUTH_SECRET', 'secret')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  calls = []
  const { hashAdminPin } = await import('./_storeAuth.js')
  const user = { id: 'u1', email: 'admin@stores.haeyul.invalid', app_metadata: { role: 'admin' } }
  vi.stubGlobal('fetch', async (input, init) => {
    const url = String(input)
    calls.push(`${init?.method ?? 'GET'} ${new URL(url).pathname}`)
    if (url.includes('/rest/v1/')) return json([{ pin_hash: hashAdminPin('123456'), failed_attempts: 0, locked_until: null }])
    if (htmlCount > 0) {
      htmlCount -= 1
      return html()
    }
    if (url.includes('/admin/users')) return json({ users: [user] })
    return json({ access_token: 'a', refresh_token: 'r', expires_in: 3600, expires_at: 9999999999, token_type: 'bearer', user })
  })
  handler = (await import('./admin.js')).default
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const login = async () => {
  const res = fakeRes()
  await handler({ method: 'POST', body: { action: 'login', pin: '123456' }, headers: {} }, res)
  return res
}

describe('관리자 로그인 중 인증 서버가 웹페이지로 답할 때', () => {
  it('한 번이면 다시 시도해서 들어간다', async () => {
    htmlCount = 1
    const res = await login()
    expect(res.statusCode).toBe(200)
    expect(res.body.session.access_token).toBe('a')
  })

  it('계속되면 영어 문구 대신 한글로 안내하고, 계정 비밀번호는 건드리지 않는다', async () => {
    htmlCount = 99
    const res = await login()
    expect(res.statusCode).toBe(503)
    expect(res.body).toEqual({ error: '로그인 서버가 잠시 불안정해요. 잠시 후 다시 시도해주세요.', temporary: true })
    expect(calls.some((c) => c.startsWith('PUT'))).toBe(false)
  })
})
