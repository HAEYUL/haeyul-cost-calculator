import { addDays, todayStr } from './vendorLedger'
import { rowDateStr } from './rowDateStr'

// 명세표 입력 검사: 연도를 잘못 읽은 입고일(2026 → 2056)과, 물건이 아닌 이월 잔액("미수금")이 품목으로
// 들어간 것을 찾는다. 둘 다 미지급금을 실제보다 크게 만든다.

// 보통 일주일 안에 입력하므로, 새로 입력하는 입고일이 이보다 오래되면 확인받는다.
export const RECENT_DAYS = 7
// 이미 저장된 명세표는 입력한 날보다 이만큼 이상 오래된 입고일만 점검 목록에 올린다.
export const STALE_DAYS = 60

// 연도 칸에 다섯 자리 이상(20261년)이 들어갈 수 있어, 글자가 아니라 숫자로 비교한다.
function compareDates(a, b) {
  const x = a.split('-').map(Number)
  const y = b.split('-').map(Number)
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]
}

export const isFutureDate = (date, today = todayStr()) => Boolean(date) && compareDates(date, today) > 0

// 연도만 잘못된 것으로 보이면 고칠 날짜를 제안한다: 월·일이 같고 최근 STALE_DAYS일 안인 날짜.
export function suggestDate(date, today = todayStr()) {
  if (!date) return null
  const monthDay = date.split('-').slice(1).join('-')
  const thisYear = Number(today.slice(0, 4))
  const oldest = addDays(today, -STALE_DAYS)
  for (const year of [thisYear, thisYear - 1]) {
    const candidate = `${year}-${monthDay}`
    // 2월 29일처럼 그 해에 없는 날짜는 건너뛴다.
    if (candidate === date || addDays(candidate, 0) !== candidate) continue
    if (candidate <= today && candidate >= oldest) return candidate
  }
  return null
}

// 저장 전 입고일 검사. 문제가 없으면 null.
// originalDate: 저장된 명세표를 수정할 때의 원래 입고일(없었으면 ''). 날짜를 바꾸지 않았으면 미래 날짜만 알린다.
export function checkInvoiceDate(date, { today = todayStr(), originalDate } = {}) {
  if (isFutureDate(date, today)) return { type: 'future', suggestion: suggestDate(date, today) }
  if (originalDate !== undefined && (originalDate ?? '') === (date ?? '')) return null
  if (!date) return { type: 'missing', suggestion: null }
  if (compareDates(date, addDays(today, -RECENT_DAYS)) < 0) return { type: 'old', suggestion: suggestDate(date, today) }
  return null
}

const PRIOR_BALANCE = /^(전|전일|전월|전기|이월)(미수|미수금|잔액|잔고|잔금)$|^미수금?$|^(전일|전월|전기)?이월금?액?$|^전월분?미수금?$|^외상(값|대금|금|잔액)?$/
const CURRENT_BALANCE = /^(현|총|당월|누계|누적)(미수|미수금|잔액|잔고|잔금)$/
const UNKNOWN_BALANCE = /^(잔액|잔고|잔금)$/

// 품목 이름이 물건이 아니라 잔액이면 어떤 잔액인지 돌려준다: 'prior'(전잔액) | 'current'(현잔액) | 'unknown' | null
// 이름 전체가 잔액 말일 때만 잡는다 — "미수가루" 같은 진짜 물건은 걸리지 않는다.
export function balanceItemKind(name) {
  const norm = (name ?? '').replace(/\(.*?\)/g, '').replace(/[\s:·.,\-_/*[\]]/g, '')
  if (PRIOR_BALANCE.test(norm)) return 'prior'
  if (CURRENT_BALANCE.test(norm)) return 'current'
  if (UNKNOWN_BALANCE.test(norm)) return 'unknown'
  return null
}

// 저장된 명세표에서 다시 봐야 할 것을 찾는다.
// future·balanceItem은 미지급이 부풀려진 것, stale은 늦게 입력한 것일 수도 있어 확인만 권한다.
// batches: { id, invoice_date, created_at, invoices: [{ item_name, amount }] }
export function findSuspiciousBatches(batches, today = todayStr()) {
  return (batches ?? [])
    .map((batch) => {
      const future = isFutureDate(batch.invoice_date, today)
      const balanceItems = (batch.invoices ?? []).filter((i) => balanceItemKind(i.item_name))
      const enteredOn = batch.created_at ? rowDateStr({ created_at: batch.created_at }) : null
      const stale =
        Boolean(batch.invoice_date && enteredOn) && compareDates(batch.invoice_date, addDays(enteredOn, -STALE_DAYS)) <= 0
      if (!future && balanceItems.length === 0 && !stale) return null
      return { ...batch, future, balanceItems, stale, serious: future || balanceItems.length > 0 }
    })
    .filter(Boolean)
}
