// 로그인 서버(Supabase 인증)가 잠깐 불안정할 때 다시 시도하는 공용 함수. 화면(src)과 서버(api)가 같이 쓴다.
// 이럴 때는 JSON 대신 웹페이지(HTML)나 5xx가 와서 "Unexpected token '<' ..." 같은 영어 문구가 그대로 보였다.

export const TEMPORARY_AUTH_MESSAGE = '로그인 서버가 잠시 불안정해요. 잠시 후 다시 시도해주세요.'

const TEMPORARY_NAMES = ['AuthRetryableFetchError', 'AuthUnknownError', 'SyntaxError']

// 비밀번호 틀림·만료처럼 서버가 제대로 답한 오류는 false (다시 시도해도 결과가 같다).
export function isTemporaryAuthError(err) {
  if (!err) return false
  return TEMPORARY_NAMES.includes(err.name) || /^\s*<(!doctype|html)|is not valid JSON/i.test(err.message ?? '')
}

// call은 Supabase 방식({ data, error })으로 답하는 함수. 일시적인 오류면 delays만큼 쉬었다가 다시 부른다.
// 끝까지 안 되면 마지막 오류를 { data: null, error }로 돌려준다(던지지 않는다).
export async function withAuthRetry(call, delays = [300, 1000]) {
  for (let attempt = 0; ; attempt += 1) {
    let result
    try {
      result = await call()
    } catch (err) {
      if (!isTemporaryAuthError(err)) throw err
      result = { data: null, error: err }
    }
    if (!isTemporaryAuthError(result.error) || attempt >= delays.length) return result
    await new Promise((resolve) => setTimeout(resolve, delays[attempt]))
  }
}
