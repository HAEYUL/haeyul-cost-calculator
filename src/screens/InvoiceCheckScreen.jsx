import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useStore } from '../context/StoreContext'
import { supabase } from '../lib/supabaseClient'
import { STALE_DAYS, findSuspiciousBatches } from '../lib/invoiceCheck'

const fmt = (n) => Math.round(Number(n)).toLocaleString()

// 명세표 점검: 입고일이 미래이거나, 이월 잔액("미수금")이 품목으로 들어갔거나, 입력한 날보다 지나치게
// 오래된 날짜로 저장된 명세표를 모아 보여준다. [수정]으로 고치고 돌아오면 목록에서 빠진다.
export default function InvoiceCheckScreen() {
  const { store } = useStore()
  const navigate = useNavigate()

  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!store) navigate('/', { replace: true })
  }, [store, navigate])

  useEffect(() => {
    if (!store || !supabase) return
    setLoading(true)
    setError('')
    supabase
      .from('invoice_batches')
      .select('id, invoice_date, created_at, total_amount, vendors(name), invoices(item_name, amount)')
      .eq('store_code', store.code)
      .order('invoice_date', { ascending: false, nullsFirst: false })
      .then(({ data, error: err }) => {
        setLoading(false)
        if (err) {
          setError(err.message)
          return
        }
        setRows(findSuspiciousBatches(data))
      })
  }, [store])

  if (!store) return null

  const renderRow = (r) => (
    <li key={r.id} className="history-row">
      <div className="history-row-main">
        <span className="history-vendor">{r.vendors?.name ?? '거래처 미지정'}</span>
        <div className="history-row-main-end">
          <span>{fmt(r.total_amount)}원</span>
          <button type="button" className="link-btn" onClick={() => navigate(`/invoices/edit/${r.id}`)}>
            수정
          </button>
        </div>
      </div>
      <div className="history-row-sub">
        <span className={r.future ? 'alert-up' : ''}>
          입고일 {r.invoice_date ?? '날짜 미입력'}
          {r.future ? ' — 미래 날짜예요' : ''}
          {r.stale ? ` — 입력한 날보다 ${STALE_DAYS}일 이상 오래됐어요` : ''}
        </span>
      </div>
      {r.balanceItems.map((item, i) => (
        <div key={i} className="history-row-sub">
          <span className="alert-up">
            "{item.item_name}" {item.amount != null ? `${fmt(item.amount)}원이` : '이'} 품목으로 들어가 있어요
          </span>
        </div>
      ))}
    </li>
  )

  const serious = rows.filter((r) => r.serious)
  const staleOnly = rows.filter((r) => !r.serious)

  return (
    <div className="screen screen-wide">
      <div className="screen-header">
        <button type="button" className="link-btn" onClick={() => navigate('/vendors')}>
          ← 거래처 관리
        </button>
        <h1>명세표 점검</h1>
        <p className="subtitle">{store.name} · 날짜나 품목이 잘못 저장된 것 같은 명세표를 찾아 고쳐요</p>
      </div>

      <p className="hint">
        종이 명세표나 사진과 비교해서 [수정]으로 고쳐주세요. 삭제는 같은 명세표가 두 번 들어간 게 확실할 때만 하세요.
      </p>

      {!supabase && <p className="hint">Supabase가 설정되지 않았습니다.</p>}
      {loading && <p className="hint">불러오는 중...</p>}
      {error && <p className="error-text">{error}</p>}
      {supabase && !loading && !error && rows.length === 0 && <p className="success-text">확인할 명세표가 없어요.</p>}

      {serious.length > 0 && (
        <>
          <h2 className="section-title">꼭 고쳐야 할 명세표 ({serious.length}장)</h2>
          <p className="hint">미지급금이 실제와 다르게 잡혀 있을 수 있어요. 송금하기 전에 먼저 고쳐주세요.</p>
          <ul className="history-list">{serious.map(renderRow)}</ul>
        </>
      )}
      {staleOnly.length > 0 && (
        <>
          <h2 className="section-title">날짜가 오래된 명세표 ({staleOnly.length}장)</h2>
          <p className="hint">예전 명세표를 늦게 입력한 거라면 그대로 두세요. 연도가 틀린 것만 고치면 돼요.</p>
          <ul className="history-list">{staleOnly.map(renderRow)}</ul>
        </>
      )}
    </div>
  )
}
