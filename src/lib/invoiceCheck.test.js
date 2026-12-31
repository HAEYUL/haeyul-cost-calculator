import { describe, expect, it } from 'vitest'
import { balanceItemKind, checkInvoiceDate, findSuspiciousBatches, suggestDate } from './invoiceCheck'

const today = '2026-12-31'

describe('checkInvoiceDate', () => {
  it('오늘부터 7일 전까지는 경고하지 않는다', () => {
    expect(checkInvoiceDate('2026-12-31', { today })).toBeNull()
    expect(checkInvoiceDate('2026-12-24', { today })).toBeNull()
  })
  it('8일 전부터, 미래, 빈 날짜는 경고한다', () => {
    expect(checkInvoiceDate('2026-12-23', { today }).type).toBe('old')
    expect(checkInvoiceDate('2027-01-01', { today }).type).toBe('future')
    expect(checkInvoiceDate('', { today }).type).toBe('missing')
  })
  it('연도만 틀린 날짜는 고칠 날짜를 제안한다', () => {
    expect(checkInvoiceDate('2056-12-19', { today })).toEqual({ type: 'future', suggestion: '2026-12-19' })
    expect(checkInvoiceDate('20261-12-19', { today })).toEqual({ type: 'future', suggestion: '2026-12-19' })
    expect(checkInvoiceDate('10000-12-19', { today }).type).toBe('future')
    expect(checkInvoiceDate('2025-12-19', { today })).toEqual({ type: 'old', suggestion: '2026-12-19' })
    expect(suggestDate('2025-12-30', '2026-01-03')).toBeNull()
    expect(suggestDate('2026-12-30', '2026-01-03')).toBe('2025-12-30')
    expect(suggestDate('2028-02-29', '2026-03-05')).toBeNull()
  })
  it('수정할 때 날짜를 안 바꿨으면 미래 날짜만 경고한다', () => {
    expect(checkInvoiceDate('2026-10-05', { today, originalDate: '2026-10-05' })).toBeNull()
    expect(checkInvoiceDate('', { today, originalDate: '' })).toBeNull()
    expect(checkInvoiceDate('2026-10-06', { today, originalDate: '2026-10-05' }).type).toBe('old')
    expect(checkInvoiceDate('2056-12-19', { today, originalDate: '2056-12-19' }).type).toBe('future')
  })
})

describe('balanceItemKind', () => {
  it('잔액을 뜻하는 이름만 잡는다', () => {
    for (const n of ['미수금', '전 미수금', '전잔액', '전일잔고', '전잔금', '이월금', '전월이월', '미수금(전월)', '외상값', '이월잔액'])
      expect(balanceItemKind(n), n).toBe('prior')
    for (const n of ['현잔액', '총미수금', '총잔금']) expect(balanceItemKind(n), n).toBe('current')
    expect(balanceItemKind('잔액')).toBe('unknown')
    for (const n of ['두부', '미수가루', '전복', '잔멸치', '', null]) expect(balanceItemKind(n), String(n)).toBeNull()
  })
})

describe('findSuspiciousBatches', () => {
  it('미래 날짜·잔액 품목·지나치게 오래된 날짜만 찾는다', () => {
    const b = (id, invoice_date, item = '두부') => ({
      id,
      invoice_date,
      created_at: '2026-12-20T03:00:00Z',
      invoices: [{ item_name: item, amount: 1000 }],
    })
    const found = findSuspiciousBatches(
      [b('ok', '2026-12-19'), b('late', '2026-11-20'), b('future', '2056-12-19', '미수금'), b('carry', '2026-12-19', '전잔액'), b('stale', '2016-12-19')],
      today,
    )
    expect(found.map((f) => [f.id, f.future, f.balanceItems.length, f.stale, f.serious])).toEqual([
      ['future', true, 1, false, true],
      ['carry', false, 1, false, true],
      ['stale', false, 0, true, false],
    ])
  })
})
