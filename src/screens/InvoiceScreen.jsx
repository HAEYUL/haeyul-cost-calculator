import { Fragment, useEffect, useState } from 'react'
import { useLocation, useNavigate, useParams } from 'react-router-dom'
import { useStore } from '../context/StoreContext'
import { supabase } from '../lib/supabaseClient'
import { compressImage } from '../lib/compressImage'
import InvoiceHistory from '../components/InvoiceHistory'
import { useGoBack } from '../hooks/usePageHistoryState'
import AmountInput from '../components/AmountInput'
import { latestInvoiceInfoByItem, computeMenuCost } from '../lib/costCalc'
import { UNIT_LABELS } from '../lib/units'
import { unusualQuantity } from '../lib/quantityCheck'
import { findLinkedPayment, paidBatchIds } from '../lib/batchPayment'
import { findVatAmountFixes } from '../lib/vatAmountFix'
import { balanceItemKind, checkInvoiceDate, RECENT_DAYS } from '../lib/invoiceCheck'
import { apiFetch } from '../lib/apiFetch'

const MARGIN_WARNING_RATIO = 40

function emptyItem() {
  return { name: '', quantity: '', unitPrice: '', unit: 'kg', amount: '', vat: '' }
}

function base64ToBlob(base64, mediaType) {
  const byteChars = atob(base64)
  const bytes = new Uint8Array(byteChars.length)
  for (let i = 0; i < byteChars.length; i++) bytes[i] = byteChars.charCodeAt(i)
  return new Blob([bytes], { type: mediaType })
}

function matchVendor(vendors, name) {
  if (!name) return null
  const norm = name.trim().toLowerCase()
  if (!norm) return null
  return vendors.find((v) => v.name.trim().toLowerCase() === norm) ?? null
}

function levenshtein(a, b) {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array(b.length).fill(0)])
  for (let j = 0; j <= b.length; j++) dp[0][j] = j
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = a[i - 1] === b[j - 1] ? dp[i - 1][j - 1] : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1])
    }
  }
  return dp[a.length][b.length]
}

// 완전히 같은 이름은 아니지만 오타/표기 차이로 같은 거래처일 가능성이 있는 기존 거래처를 찾는다
// (예: "권스유통" vs "퀸스유통"). 저장 전에 사용자에게 확인을 받아 거래처가 쪼개지는 걸 막는다.
function findSimilarVendor(vendors, name) {
  if (!name) return null
  const norm = name.trim().toLowerCase()
  if (!norm) return null
  let best = null
  let bestSimilarity = 0
  for (const v of vendors) {
    const vNorm = v.name.trim().toLowerCase()
    if (vNorm === norm) continue
    const maxLen = Math.max(norm.length, vNorm.length)
    if (maxLen === 0) continue
    const similarity = 1 - levenshtein(norm, vNorm) / maxLen
    if (similarity > bestSimilarity) {
      bestSimilarity = similarity
      best = v
    }
  }
  return bestSimilarity >= 0.6 ? best : null
}

// "물품명/2kg"처럼 뒤에 규격(포장 단위·중량 등)이 "/"로 붙어 있으면, 그 앞부분만 핵심
// 이름으로 본다. 같은 물품이라도 배송마다 규격이 달라 붙는 경우가 많기 때문이다.
function itemNamePrefix(name) {
  const idx = name.indexOf('/')
  return (idx >= 0 ? name.slice(0, idx) : name).trim()
}

// 완전히 같은 이름은 아니지만 오타/표기 차이로 같은 물품일 가능성이 있는 기존 물품명을 찾는다.
// 거래처(0.6)보다 훨씬 엄격한 기준(0.9)을 쓰는 이유는, 물품명은 "돼지고기 앞다리" vs
// "돼지고기 뒷다리"처럼 비슷해 보여도 실제로는 다른 품목인 경우가 많기 때문이다.
// 전체 문자열 유사도로 못 잡아도, 뒤에 붙은 규격만 다르고 핵심 이름(앞부분)이 완전히
// 같으면 그것도 같은 물품일 가능성으로 잡아준다.
function findSimilarItemName(existingNames, name) {
  const norm = name.trim()
  if (!norm) return null
  let best = null
  let bestSimilarity = 0
  for (const existing of existingNames) {
    const eNorm = existing.trim()
    if (eNorm === norm) continue
    const maxLen = Math.max(norm.length, eNorm.length)
    if (maxLen === 0) continue
    const similarity = 1 - levenshtein(norm, eNorm) / maxLen
    if (similarity > bestSimilarity) {
      bestSimilarity = similarity
      best = eNorm
    }
  }
  if (bestSimilarity >= 0.9) return best

  const normPrefix = itemNamePrefix(norm)
  if (normPrefix && normPrefix !== norm) {
    const prefixMatch = existingNames.find(
      (existing) => existing.trim() !== norm && itemNamePrefix(existing.trim()) === normPrefix,
    )
    if (prefixMatch) return prefixMatch
  }
  return null
}

function itemAmount(item) {
  if (item.amount !== '') return Number(item.amount)
  const q = item.quantity === '' ? null : Number(item.quantity)
  const p = item.unitPrice === '' ? null : Number(item.unitPrice)
  return q != null && p != null ? q * p : 0
}

function itemVat(item) {
  return item.vat === '' ? 0 : Number(item.vat)
}

// vat_separate 거래처(금액=공급가액만, 부가세 별도)는 원가계산에서 다른 거래처와 같은 기준(부가세
// 포함 실구매단가)으로 비교할 수 있도록 단가를 환산해 별도 컬럼에 저장한다. 부가세 별도가 아니면
// null(=원가계산에서 unit_price를 그대로 씀).
function vatIncludedUnitPrice(item, vatSeparate) {
  if (!vatSeparate) return null
  const unitPrice = item.unitPrice === '' ? null : Number(item.unitPrice)
  const amount = item.amount === '' ? null : Number(item.amount)
  const vat = item.vat === '' ? null : Number(item.vat)
  if (unitPrice == null || amount == null || vat == null || amount <= 0) return null
  return unitPrice * ((amount + vat) / amount)
}

// 반올림 오차 등을 감안한 허용 오차(원)
const AMOUNT_TOLERANCE = 1

// 수량×단가와 입력된 금액이 다른 품목을 찾는다 (세 값이 모두 있을 때만 검사)
function findItemMismatches(items) {
  return items
    .filter((item) => item.name.trim() && item.quantity !== '' && item.unitPrice !== '' && item.amount !== '')
    .map((item) => {
      const expected = Number(item.quantity) * Number(item.unitPrice)
      const actual = Number(item.amount)
      return Math.abs(expected - actual) > AMOUNT_TOLERANCE ? { name: item.name.trim(), expected, actual } : null
    })
    .filter(Boolean)
}

export default function InvoiceScreen() {
  // 매니저도 "바로 결제 완료"(즉시 결제)는 남길 수 있다(DB가 같은 거래처·날짜·금액 명세표일 때만 허용).
  // 원가 자료는 매니저가 열 수 없어 원가율 경고는 관리자만 본다.
  const { store, isAdmin } = useStore()
  const navigate = useNavigate()
  const location = useLocation()
  const { batchId } = useParams()
  const editMode = Boolean(batchId)
  // 수정 화면은 저장·취소하면 들어온 화면(입고 내역·거래처 상세·부가세 점검)으로 돌아간다. 그 화면이
  // 기간·필터를 방문 기록에 남겨두므로 보던 그대로 보인다. 링크로 바로 열었으면 거래처 상세로 간다.
  const goBack = useGoBack('/invoices')

  const [loadingEdit, setLoadingEdit] = useState(editMode)
  // 수정 전 명세표 값과 품목 id. 저장할 때 새 품목을 먼저 넣고 예전 품목을 지우고, 연결된 결제를 찾는 데 쓴다.
  const [originalBatch, setOriginalBatch] = useState(null)
  const [previewUrl, setPreviewUrl] = useState(null)
  const [pendingImage, setPendingImage] = useState(null)
  const [analyzing, setAnalyzing] = useState(false)
  const [analyzed, setAnalyzed] = useState(false)
  const [error, setError] = useState('')
  const [vendors, setVendors] = useState([])
  const [vendorsVersion, setVendorsVersion] = useState(0)
  const [itemNameRecords, setItemNameRecords] = useState([])
  const [dismissedSimilarItems, setDismissedSimilarItems] = useState(new Set())
  const [dismissedUnitMismatches, setDismissedUnitMismatches] = useState(new Set())
  const [focusedNameIndex, setFocusedNameIndex] = useState(null)
  const [vendorId, setVendorId] = useState('')
  const [newVendorName, setNewVendorName] = useState('')
  const [similarVendorPrompt, setSimilarVendorPrompt] = useState(null)
  const [date, setDate] = useState('')
  const [statementBalance, setStatementBalance] = useState('')
  const [invoiceTotal, setInvoiceTotal] = useState('')
  // 명세표의 "전일입금"(전잔액 + 당일 − 전일입금 = 현잔액). 저장하지 않고 현잔액 확인에만 쓴다.
  const [previousDayPayment, setPreviousDayPayment] = useState('')
  const [currentBalance, setCurrentBalance] = useState('')
  const [paidInFull, setPaidInFull] = useState(false)
  const [paidInFullSuggested, setPaidInFullSuggested] = useState(false)
  const [previousBatchBalance, setPreviousBatchBalance] = useState(null)
  const [items, setItems] = useState([])
  const [saving, setSaving] = useState(false)
  const [saveMessage, setSaveMessage] = useState('')
  const [priceChanges, setPriceChanges] = useState([])
  const [marginAlerts, setMarginAlerts] = useState([])
  const [historyKey, setHistoryKey] = useState(0)
  const [duplicateWarning, setDuplicateWarning] = useState(null)
  // "날짜 맞아요"로 확인한 입고일. 날짜를 다시 바꾸면 새로 확인받는다.
  const [confirmedDate, setConfirmedDate] = useState(null)
  // "실제 물품이에요"로 확인한, 이름이 잔액처럼 보이는 품목 이름
  const [confirmedItemNames, setConfirmedItemNames] = useState(new Set())

  useEffect(() => {
    if (!store) navigate('/', { replace: true })
  }, [store, navigate])

  useEffect(() => {
    if (!store || !supabase) return
    supabase
      .from('vendors')
      .select('id, name, vat_separate')
      .eq('store_code', store.code)
      .order('name')
      .then(({ data, error: err }) => {
        if (!err) setVendors(data ?? [])
      })
  }, [store, vendorsVersion])

  useEffect(() => {
    if (!store || !supabase) return
    supabase
      .from('invoices')
      .select('item_name, vendor_id, unit, quantity, created_at')
      .eq('store_code', store.code)
      .then(({ data, error: err }) => {
        if (!err) setItemNameRecords(data ?? [])
      })
  }, [store, historyKey])

  // 거래처를 고르면, 그 거래처의 가장 최근 명세표가 입고 당일 결제된 것(즉시 결제 거래처)인지 보고
  // "바로 결제 완료"를 미리 체크해 둔다. 15일·말일에 몰아서 결제하는 거래처는 체크하지 않는다.
  useEffect(() => {
    if (editMode) return
    if (!store || !supabase || !vendorId || vendorId === 'new') {
      setPaidInFull(false)
      setPaidInFullSuggested(false)
      return
    }
    let cancelled = false
    Promise.all([
      supabase
        .from('invoice_batches')
        .select('id, vendor_id, invoice_date, total_amount')
        .eq('store_code', store.code)
        .eq('vendor_id', vendorId)
        .not('invoice_date', 'is', null)
        .order('invoice_date', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(1),
      supabase.from('vendor_payments').select('vendor_id, amount, paid_date').eq('store_code', store.code).eq('vendor_id', vendorId),
    ]).then(([batchRes, paymentRes]) => {
      if (cancelled || batchRes.error || paymentRes.error) return
      const latest = batchRes.data?.[0]
      const wasPaidImmediately = latest ? paidBatchIds([latest], paymentRes.data ?? []).has(latest.id) : false
      setPaidInFull(wasPaidImmediately)
      setPaidInFullSuggested(wasPaidImmediately)
    })
    return () => {
      cancelled = true
    }
  }, [store, vendorId, editMode])

  // 거래처+입고일이 정해지면, 그 거래처가 이 날짜보다 전에 마지막으로 저장한 명세표의
  // 현잔액을 불러온다. "이번 명세표의 전잔액"이 그 값과 이어지는지 대조하기 위함이다.
  useEffect(() => {
    if (!store || !supabase || !vendorId || vendorId === 'new' || !date) {
      setPreviousBatchBalance(null)
      return
    }
    let query = supabase
      .from('invoice_batches')
      .select('current_balance, invoice_date')
      .eq('store_code', store.code)
      .eq('vendor_id', vendorId)
      .not('current_balance', 'is', null)
      .lt('invoice_date', date)
      .order('invoice_date', { ascending: false })
      .limit(1)
    if (editMode && batchId) query = query.neq('id', batchId)
    let cancelled = false
    query.then(async ({ data, error: err }) => {
      if (cancelled) return
      if (err || !data?.length) {
        setPreviousBatchBalance(null)
        return
      }
      const previous = { balance: Number(data[0].current_balance), date: data[0].invoice_date }
      // 직전 명세표 이후 이번 명세표 전날까지 앱에 입력한 결제. 전잔액에서 송금을 이미 뺀 양식은
      // 이만큼 차이 나는 게 정상이라, 확인할 때 같이 반영한다.
      const { data: paid } = await supabase
        .from('vendor_payments')
        .select('amount')
        .eq('store_code', store.code)
        .eq('vendor_id', vendorId)
        .gte('paid_date', previous.date)
        .lt('paid_date', date)
      if (cancelled) return
      setPreviousBatchBalance({ ...previous, paidBetween: (paid ?? []).reduce((sum, p) => sum + Number(p.amount), 0) })
    })
    return () => {
      cancelled = true
    }
  }, [store, vendorId, date, editMode, batchId])

  // 수정 모드: 기존 명세표와 품목을 불러와 입력 폼에 채워 넣는다.
  useEffect(() => {
    if (!editMode || !store) return
    if (!supabase) {
      setLoadingEdit(false)
      return
    }
    setLoadingEdit(true)
    setError('')
    supabase
      .from('invoice_batches')
      .select(
        'id, vendor_id, invoice_date, statement_balance, current_balance, total_amount, invoices(id, item_name, quantity, unit_price, unit, amount, vat)',
      )
      .eq('id', batchId)
      .single()
      .then(({ data, error: err }) => {
        setLoadingEdit(false)
        if (err) {
          setError(err.message)
          return
        }
        setOriginalBatch({
          id: data.id,
          vendor_id: data.vendor_id,
          invoice_date: data.invoice_date,
          total_amount: data.total_amount,
          itemIds: (data.invoices ?? []).map((item) => item.id),
        })
        setVendorId(data.vendor_id)
        setDate(data.invoice_date ?? '')
        setStatementBalance(data.statement_balance != null ? String(data.statement_balance) : '')
        setInvoiceTotal(data.total_amount != null ? String(data.total_amount) : '')
        setCurrentBalance(data.current_balance != null ? String(data.current_balance) : '')
        setItems(
          (data.invoices ?? []).map((item) => ({
            name: item.item_name ?? '',
            quantity: item.quantity != null ? String(item.quantity) : '',
            unitPrice: item.unit_price != null ? String(item.unit_price) : '',
            unit: item.unit ?? 'kg',
            amount: item.amount != null ? String(item.amount) : '',
            vat: item.vat != null ? String(item.vat) : '',
          })),
        )
      })
  }, [editMode, batchId, store])

  if (!store) return null

  const handleFileChange = async (e) => {
    const file = e.target.files?.[0]
    if (!file) return
    setError('')
    setSaveMessage('')
    try {
      const { base64, mediaType, previewUrl: preview } = await compressImage(file)
      setPendingImage({ imageBase64: base64, mediaType })
      setPreviewUrl(preview)
      setVendorId('')
      setNewVendorName('')
      setSimilarVendorPrompt(null)
      setDate('')
      setStatementBalance('')
      setInvoiceTotal('')
      setCurrentBalance('')
      setPreviousDayPayment('')
      setItems([])
      setDuplicateWarning(null)
      setAnalyzed(false)
    } catch (err) {
      setError(err.message)
    }
  }

  const handleAnalyze = async () => {
    if (!pendingImage) return
    setAnalyzing(true)
    setError('')
    setAnalyzed(false)
    try {
      const res = await apiFetch('/api/analyze-invoice', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(pendingImage),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || '분석에 실패했습니다')
      const matched = matchVendor(vendors, data.vendor)
      if (matched) {
        setVendorId(matched.id)
        setNewVendorName('')
        setSimilarVendorPrompt(null)
      } else if (data.vendor) {
        const similar = findSimilarVendor(vendors, data.vendor)
        if (similar) {
          setVendorId('')
          setNewVendorName('')
          setSimilarVendorPrompt({ existingVendor: similar, newName: data.vendor })
        } else {
          setVendorId('new')
          setNewVendorName(data.vendor)
          setSimilarVendorPrompt(null)
        }
      } else {
        setVendorId('')
        setNewVendorName('')
        setSimilarVendorPrompt(null)
      }
      setDate(data.date ?? '')
      setConfirmedDate(null)
      setConfirmedItemNames(new Set())
      setStatementBalance(data.statementBalance != null ? String(data.statementBalance) : '')
      setInvoiceTotal(data.totalAmount != null ? String(data.totalAmount) : '')
      setCurrentBalance(data.currentBalance != null ? String(data.currentBalance) : '')
      setPreviousDayPayment(data.previousDayPayment ? String(data.previousDayPayment) : '')
      setItems(
        (data.items ?? []).map((item) => ({
          name: item.name ?? '',
          quantity: item.quantity != null ? String(item.quantity) : '',
          unitPrice: item.unitPrice != null ? String(item.unitPrice) : '',
          unit: item.unit ?? 'kg',
          amount: item.amount != null ? String(item.amount) : '',
          vat: item.vat != null ? String(item.vat) : '',
        })),
      )
      setAnalyzed(true)
    } catch (err) {
      setError(err.message)
    } finally {
      setAnalyzing(false)
    }
  }

  const updateItem = (index, field, value) => {
    setItems((prev) => prev.map((item, i) => (i === index ? { ...item, [field]: value } : item)))
  }

  const addItem = () => setItems((prev) => [...prev, emptyItem()])
  const removeItem = (index) => setItems((prev) => prev.filter((_, i) => i !== index))

  const handleSave = async (skipDuplicateCheck = false, dateConfirmed = false) => {
    if (!supabase) {
      setError('Supabase가 설정되지 않아 저장할 수 없습니다.')
      return
    }
    if (vendorId === 'new' && !newVendorName.trim()) {
      setError('새 거래처명을 입력하세요.')
      return
    }
    if (!vendorId || items.length === 0) {
      setError('거래처와 최소 1개의 품목이 필요합니다.')
      return
    }
    if (balanceItems.length > 0) {
      setError('물건이 아닌 잔액이 품목에 들어가 있어요. 아래 안내를 먼저 확인해주세요.')
      return
    }
    if (dateIssue && !dateConfirmed) {
      setError('입고일을 확인해주세요.')
      return
    }
    if (!editMode && paidInFull && !date) {
      setError('"바로 결제 완료"를 체크했으면 입고일을 넣어주세요. 날짜가 없으면 결제가 장부에 반영되지 않아요.')
      return
    }

    setSaving(true)
    setError('')
    setSaveMessage('')
    setPriceChanges([])
    setMarginAlerts([])
    setDuplicateWarning(null)

    let resolvedVendorId = vendorId
    let resolvedVendorName
    let didCreateVendor = false

    if (vendorId === 'new') {
      const trimmedName = newVendorName.trim()
      const { data: vendorRow, error: vendorErr } = await supabase
        .from('vendors')
        .upsert({ store_code: store.code, name: trimmedName }, { onConflict: 'store_code,name' })
        .select('id, name')
        .single()
      if (vendorErr) {
        setSaving(false)
        setError(vendorErr.message)
        return
      }
      resolvedVendorId = vendorRow.id
      resolvedVendorName = vendorRow.name
      didCreateVendor = true
    } else {
      resolvedVendorName = vendors.find((v) => v.id === vendorId)?.name ?? ''
    }

    // 새로 만든 거래처는 항상 부가세 별도가 아닌 기본값(false)으로 시작한다.
    const resolvedVendorVatSeparate = didCreateVendor
      ? false
      : (vendors.find((v) => v.id === resolvedVendorId)?.vat_separate ?? false)

    const validItems = items.filter((item) => item.name.trim())

    // 명세표에 적힌 당일 입고액이 있으면 그 금액을 입고액으로 저장한다. 금액이 맞으면 품목 합계와 같고,
    // 자투리 할인처럼 차이를 확인하고 "그래도 저장"한 경우엔 거래처가 실제로 청구한 금액이 장부에 들어가야 한다.
    const itemsTotal = validItems.reduce(
      (sum, item) => sum + itemAmount(item) + (resolvedVendorVatSeparate ? itemVat(item) : 0),
      0,
    )
    // 부가세 별도 거래처의 당일 입고액이 공급가 합계로 적혀 있으면 부가세를 더한 품목 합계로 저장한다.
    const supplyTotal = validItems.reduce((sum, item) => sum + itemAmount(item), 0)
    const isSupplyOnlyTotal =
      resolvedVendorVatSeparate && invoiceTotal !== '' && Math.abs(Number(invoiceTotal) - supplyTotal) <= AMOUNT_TOLERANCE
    const savedTotal =
      invoiceTotal !== '' && Number.isFinite(Number(invoiceTotal)) && !isSupplyOnlyTotal ? Number(invoiceTotal) : itemsTotal

    // 수정 모드: 새 명세표를 만드는 대신 기존 전표(batch)와 그 품목들을 덮어쓴다.
    // 중복 검사·단가 변동 알림은 새로 입고된 게 아니라 오입력을 고치는 것이므로 건너뛴다.
    if (editMode) {
      const editRows = validItems.map((item) => ({
        store_code: store.code,
        vendor: resolvedVendorName,
        vendor_id: resolvedVendorId,
        batch_id: batchId,
        item_name: item.name.trim(),
        quantity: item.quantity === '' ? null : Number(item.quantity),
        unit_price: item.unitPrice === '' ? null : Number(item.unitPrice),
        unit: item.unit || null,
        amount: item.amount === '' ? null : Number(item.amount),
        vat: item.vat === '' ? null : Number(item.vat),
        vat_included_unit_price: vatIncludedUnitPrice(item, resolvedVendorVatSeparate),
        invoice_date: date || null,
      }))

      // 수정 전 명세표에 짝지어진 결제(바로 결제 완료·[결제완료])를 미리 찾아둔다.
      const linkedPayment = originalBatch ? await findLinkedPayment({ storeCode: store.code, batch: originalBatch }) : null

      // 새 품목을 먼저 넣고, 명세표를 고친 뒤, 예전 품목을 지운다. 중간에 인터넷이 끊겨도 품목이 사라지지 않는다.
      const { data: insertedRows, error: insertEditErr } = await supabase.from('invoices').insert(editRows).select('id')
      if (insertEditErr) {
        setSaving(false)
        setError(insertEditErr.message)
        return
      }

      const { error: updateErr } = await supabase
        .from('invoice_batches')
        .update({
          vendor_id: resolvedVendorId,
          invoice_date: date || null,
          total_amount: savedTotal,
          statement_balance: statementBalance === '' ? null : Number(statementBalance),
          current_balance: currentBalance === '' ? null : Number(currentBalance),
        })
        .eq('id', batchId)

      if (updateErr) {
        const newIds = (insertedRows ?? []).map((r) => r.id)
        if (newIds.length > 0) await supabase.from('invoices').delete().in('id', newIds)
        setSaving(false)
        setError(updateErr.message)
        return
      }

      const oldIds = originalBatch?.itemIds ?? []
      if (oldIds.length > 0) {
        const { error: deleteOldErr } = await supabase.from('invoices').delete().in('id', oldIds)
        if (deleteOldErr) {
          setSaving(false)
          setError(`수정은 저장됐지만 예전 품목을 지우지 못해 품목이 두 번 보일 수 있어요. 이 명세표를 다시 [수정]으로 열어 중복된 품목을 지워주세요. (${deleteOldErr.message})`)
          return
        }
      }

      // 결제 처리된 명세표였다면 결제 금액·날짜·거래처도 같이 맞춘다(안 그러면 차액만큼 미지급이 남는다).
      if (linkedPayment) {
        const nextPaidDate = date || linkedPayment.paid_date
        const changed =
          Math.round(Number(linkedPayment.amount)) !== Math.round(savedTotal) ||
          linkedPayment.paid_date !== nextPaidDate ||
          linkedPayment.vendor_id !== resolvedVendorId
        if (changed) {
          const { error: paymentErr } = await supabase
            .from('vendor_payments')
            .update({ amount: savedTotal, paid_date: nextPaidDate, vendor_id: resolvedVendorId })
            .eq('id', linkedPayment.id)
          if (paymentErr) {
            setSaving(false)
            setError(`명세표는 고쳤지만 결제 기록을 맞추지 못했어요. 거래처 화면에서 결제 금액을 확인해주세요. (${paymentErr.message})`)
            return
          }
        }
      }

      setSaving(false)
      if (didCreateVendor) setVendorsVersion((v) => v + 1)
      if (location.key !== 'default') {
        navigate(-1)
        return
      }
      navigate(isAdmin ? `/vendors/${resolvedVendorId}` : '/invoices')
      return
    }

    // 같은 거래처 + 같은 날짜로 이미 저장된 전표가 있으면 같은 사진을 다시 올린 게
    // 아닌지 저장 전에 경고한다 (날짜 미입력이면 비교할 수 없어 건너뜀).
    // 우선순위: 명세표 전잔액이 둘 다 있고 값이 같으면(가장 확실한 신호) 바로 중복으로 본다.
    // 전잔액이 없는 경우엔 물품명이 하나라도 겹치면 중복 가능성으로 본다 — AI가 재분석 때
    // 품목을 살짝 다르게 읽어도(순서·표기 차이) 잡아내기 위해 완전 일치 대신 겹침으로 비교한다.
    if (!skipDuplicateCheck && date) {
      const { data: existingBatches, error: dupErr } = await supabase
        .from('invoice_batches')
        .select('id, statement_balance, invoices(item_name)')
        .eq('store_code', store.code)
        .eq('vendor_id', resolvedVendorId)
        .eq('invoice_date', date)

      if (dupErr) {
        setSaving(false)
        setError(dupErr.message)
        return
      }

      const currentBalance = statementBalance === '' ? null : Number(statementBalance)
      const currentNames = new Set(validItems.map((item) => item.name.trim()))
      let matchReason = null
      let overlappingNames = []
      const duplicateBatch = (existingBatches ?? []).find((b) => {
        if (currentBalance != null && b.statement_balance != null && Number(b.statement_balance) === currentBalance) {
          matchReason = 'balance'
          return true
        }
        const existingNames = new Set((b.invoices ?? []).map((i) => i.item_name))
        const overlap = [...currentNames].filter((n) => existingNames.has(n))
        if (overlap.length === 0) return false
        matchReason = 'items'
        overlappingNames = overlap
        return true
      })

      if (duplicateBatch) {
        setSaving(false)
        setDuplicateWarning({
          vendorName: resolvedVendorName,
          date,
          matchReason,
          balance: currentBalance,
          itemNames: overlappingNames,
        })
        if (didCreateVendor) setVendorsVersion((v) => v + 1)
        return
      }
    }

    // 같은 거래처의 이전 입고 내역에서 품목별 최근 단가를 조회 (물품명 정확히 일치만 비교).
    // "가장 최근"은 저장한 순서가 아니라 명세표상 입고일 기준이다 — 예전 명세표를 나중에
    // 몰아서 입력해도(입력 순서가 뒤섞여도) 항상 실제 입고 순서대로 직전 단가를 비교하기 위함.
    const { data: history, error: historyErr } = await supabase
      .from('invoices')
      .select('item_name, unit_price, invoice_date, created_at')
      .eq('store_code', store.code)
      .eq('vendor_id', resolvedVendorId)
      .order('invoice_date', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false })

    if (historyErr) {
      setSaving(false)
      setError(historyErr.message)
      return
    }

    const latestPriceByItem = new Map()
    for (const row of history ?? []) {
      if (!latestPriceByItem.has(row.item_name) && row.unit_price != null) {
        latestPriceByItem.set(row.item_name, Number(row.unit_price))
      }
    }

    const changes = []
    for (const item of validItems) {
      const name = item.name.trim()
      const newPrice = item.unitPrice === '' ? null : Number(item.unitPrice)
      const prevPrice = latestPriceByItem.get(name)
      if (newPrice != null && prevPrice != null && newPrice !== prevPrice) {
        changes.push({ itemName: name, previousPrice: prevPrice, newPrice })
      }
    }

    const totalAmount = savedTotal

    const { data: batch, error: batchErr } = await supabase
      .from('invoice_batches')
      .insert({
        store_code: store.code,
        vendor_id: resolvedVendorId,
        invoice_date: date || null,
        total_amount: totalAmount,
        statement_balance: statementBalance === '' ? null : Number(statementBalance),
        current_balance: currentBalance === '' ? null : Number(currentBalance),
      })
      .select('id')
      .single()

    if (batchErr) {
      setSaving(false)
      setError(batchErr.message)
      return
    }

    const rows = validItems.map((item) => ({
      store_code: store.code,
      vendor: resolvedVendorName,
      vendor_id: resolvedVendorId,
      batch_id: batch.id,
      item_name: item.name.trim(),
      quantity: item.quantity === '' ? null : Number(item.quantity),
      unit_price: item.unitPrice === '' ? null : Number(item.unitPrice),
      unit: item.unit || null,
      amount: item.amount === '' ? null : Number(item.amount),
      vat: item.vat === '' ? null : Number(item.vat),
      vat_included_unit_price: vatIncludedUnitPrice(item, resolvedVendorVatSeparate),
      invoice_date: date || null,
    }))

    const { error: insertErr } = await supabase.from('invoices').insert(rows)
    if (insertErr) {
      setSaving(false)
      setError(insertErr.message)
      return
    }

    // "즉시 결제 완료"를 체크하면, 전잔액/현잔액이 안 찍히는 거래처(그날그날 바로 결제)를 위해
    // 결제 기록을 따로 안 남겨도 되게 이 명세표 합계금액만큼 결제를 자동으로 같이 남긴다.
    let paymentNote = ''
    if (paidInFull) {
      const { error: paymentErr } = await supabase.from('vendor_payments').insert({
        store_code: store.code,
        vendor_id: resolvedVendorId,
        amount: totalAmount,
        paid_date: date || null,
        memo: '즉시 결제(자동)',
      })
      if (paymentErr) {
        console.error(paymentErr)
        paymentNote = ' (결제 기록은 저장하지 못했어요 — 거래처 화면에서 직접 입력해주세요)'
      }
    }

    if (changes.length > 0) {
      const changeRows = changes.map((c) => ({
        store_code: store.code,
        vendor: resolvedVendorName,
        vendor_id: resolvedVendorId,
        item_name: c.itemName,
        previous_price: c.previousPrice,
        new_price: c.newPrice,
        invoice_date: date || null,
      }))
      const { error: changeErr } = await supabase.from('price_changes').insert(changeRows)
      if (changeErr) console.error(changeErr)
    }

    // 명세표 원본 사진을 Storage에 보관한다 (최선 노력 — 실패해도 이미 저장된 입고 데이터는
    // 그대로 유지하고, 저장 자체를 막지 않는다).
    if (pendingImage) {
      try {
        const blob = base64ToBlob(pendingImage.imageBase64, pendingImage.mediaType)
        const path = `${store.code}/${batch.id}.jpg`
        const { error: uploadErr } = await supabase.storage.from('invoice-photos').upload(path, blob, {
          contentType: pendingImage.mediaType,
          upsert: true,
        })
        if (uploadErr) {
          console.error(uploadErr)
        } else {
          const { error: photoPathErr } = await supabase.from('invoice_batches').update({ photo_path: path }).eq('id', batch.id)
          if (photoPathErr) console.error(photoPathErr)
        }
      } catch (uploadErr) {
        console.error(uploadErr)
      }
    }

    // 단가가 오른 품목이 레시피에 쓰이고 있으면, 그 메뉴의 원가율이 얼마나 됐는지 바로 확인해서
    // 마진이 낮아진(원가율이 높아진) 메뉴를 저장 직후에 알려준다.
    let marginWarnings = []
    if (changes.length > 0 && isAdmin) {
      const [recipesRes, mappingRes, pricesRes, allInvoicesRes] = await Promise.all([
        supabase.from('recipes').select('menu_name, ingredient_name, amount_g').eq('store_code', store.code),
        supabase
          .from('ingredient_mapping')
          .select('recipe_ingredient_name, invoice_item_name')
          .eq('store_code', store.code),
        supabase.from('menu_prices').select('menu_name, selling_price').eq('store_code', store.code),
        supabase
          .from('invoices')
          .select('item_name, unit_price, vat_included_unit_price, unit, created_at')
          .eq('store_code', store.code),
      ])

      if (!recipesRes.error && !mappingRes.error && !pricesRes.error && !allInvoicesRes.error) {
        const changedItemNames = new Set(changes.map((c) => c.itemName))
        const mappingRows = mappingRes.data ?? []
        const affectedIngredients = new Set(
          mappingRows.filter((m) => changedItemNames.has(m.invoice_item_name)).map((m) => m.recipe_ingredient_name),
        )
        const recipeRows = recipesRes.data ?? []
        const affectedMenus = new Set(
          recipeRows.filter((r) => affectedIngredients.has(r.ingredient_name)).map((r) => r.menu_name),
        )

        const mappingByIngredient = new Map(mappingRows.map((m) => [m.recipe_ingredient_name, m.invoice_item_name]))
        const infoByItem = latestInvoiceInfoByItem(allInvoicesRes.data ?? [])
        const sellingByMenu = new Map((pricesRes.data ?? []).map((p) => [p.menu_name, Number(p.selling_price)]))

        marginWarnings = [...affectedMenus]
          .map((menuName) => {
            const menuRecipeRows = recipeRows.filter((r) => r.menu_name === menuName)
            const { totalCost } = computeMenuCost({ recipeRows: menuRecipeRows, mappingByIngredient, infoByItem })
            const sellingPrice = sellingByMenu.get(menuName) ?? null
            const ratio = sellingPrice ? (totalCost / sellingPrice) * 100 : null
            return { menuName, ratio }
          })
          .filter((m) => m.ratio != null && m.ratio >= MARGIN_WARNING_RATIO)
          .sort((a, b) => b.ratio - a.ratio)
      }
    }

    setSaving(false)
    setSaveMessage('저장했습니다.' + paymentNote)
    setPriceChanges(changes)
    setMarginAlerts(marginWarnings)
    setHistoryKey((k) => k + 1)
    setPendingImage(null)
    setPreviewUrl(null)
    setAnalyzed(false)
    setVendorId('')
    setNewVendorName('')
    setSimilarVendorPrompt(null)
    setDate('')
    setStatementBalance('')
    setInvoiceTotal('')
    setCurrentBalance('')
    setPreviousDayPayment('')
    setPaidInFull(false)
    setPaidInFullSuggested(false)
    setItems([])
    setConfirmedDate(null)
    setConfirmedItemNames(new Set())
    if (didCreateVendor) setVendorsVersion((v) => v + 1)
  }

  const itemNames = [...new Set(itemNameRecords.map((r) => r.item_name))]

  // 물품명 자동완성 후보: 이 거래처가 예전에 납품한 물품명을 우선 보여주고, 거래처를
  // 아직 안 골랐거나 새 거래처를 추가하는 중이면 매장 전체 물품명에서 찾는다.
  const autocompleteCandidates = (typed) => {
    const norm = typed.trim()
    if (!norm) return []
    const pool =
      vendorId && vendorId !== 'new'
        ? itemNameRecords.filter((r) => r.vendor_id === vendorId)
        : itemNameRecords
    const names = [...new Set(pool.map((r) => r.item_name))]
    return names.filter((n) => n !== norm && n.includes(norm)).slice(0, 8)
  }

  // 대부분 거래처는 금액(item.amount)에 이미 부가세가 포함된 값(공급가+부가세)이라 여기에 부가세를
  // 또 더하면 이중으로 계산된다. "부가세 별도" 거래처만 금액이 공급가액만이라 부가세를 더해야 한다.
  const currentVendorVatSeparate = vendors.find((v) => v.id === vendorId)?.vat_separate ?? false

  const itemMismatches = findItemMismatches(items)
  const vatAmountFixes = findVatAmountFixes(items, currentVendorVatSeparate)
  const vatAmountFixTotal = vatAmountFixes.reduce((sum, f) => sum + f.to - f.from, 0)
  const applyVatAmountFixes = () => {
    const toByIndex = new Map(vatAmountFixes.map((f) => [f.index, f.to]))
    setItems((prev) => prev.map((item, i) => (toByIndex.has(i) ? { ...item, amount: String(toByIndex.get(i)) } : item)))
    // 저장된 명세표를 고칠 때는 당일 입고액도 예전(공급가만 더한) 합계로 들어가 있으니 같이 고친다.
    // 명세표에서 읽은 당일 입고액이 원래 맞는 값이면(품목 합계와 다르면) 건드리지 않는다.
    if (invoiceTotal !== '' && Math.abs(Number(invoiceTotal) - itemsSum) <= AMOUNT_TOLERANCE) {
      setInvoiceTotal(String(Math.round((itemsSum + vatAmountFixTotal) * 100) / 100))
    }
  }
  const validItemsForSum = items.filter((item) => item.name.trim())
  const itemsSum = validItemsForSum.reduce(
    (sum, item) => sum + itemAmount(item) + (currentVendorVatSeparate ? itemVat(item) : 0),
    0,
  )
  // 부가세 별도 거래처는 명세표 합계가 공급가 합계(부가세 빼고)로 적히는 경우가 있어, 그 값과 맞아도 정상으로 본다.
  const supplySum = validItemsForSum.reduce((sum, item) => sum + itemAmount(item), 0)
  const matchesSupplyTotal =
    currentVendorVatSeparate && invoiceTotal !== '' && Math.abs(supplySum - Number(invoiceTotal)) <= AMOUNT_TOLERANCE
  const totalMismatch =
    invoiceTotal !== '' && !matchesSupplyTotal && Math.abs(itemsSum - Number(invoiceTotal)) > AMOUNT_TOLERANCE
      ? { itemsSum, invoiceTotal: Number(invoiceTotal) }
      : null
  const hasAmountMismatch = itemMismatches.length > 0 || totalMismatch != null

  // 입고일이 미래이거나 일주일보다 오래됐거나 비어 있으면 저장 전에 확인받는다. 수정할 때는 날짜를 바꾼
  // 경우에만 묻고(미래 날짜는 항상), 저장된 값을 불러오기 전이나 아직 아무것도 안 적었을 때는 묻지 않는다.
  const readyToCheck = editMode ? originalBatch != null : date !== '' || items.length > 0
  const foundDateIssue = readyToCheck
    ? checkInvoiceDate(date, editMode ? { originalDate: originalBatch.invoice_date ?? '' } : {})
    : null
  const dateIssue = foundDateIssue && confirmedDate !== date ? foundDateIssue : null

  // "미수금"처럼 이월 잔액이 품목으로 들어간 것. 그대로 저장하면 외상값이 새 입고로 한 번 더 잡힌다.
  const balanceItems = items
    .map((item, index) => ({ item, index, name: item.name.trim(), kind: balanceItemKind(item.name) }))
    .filter((b) => b.kind && !confirmedItemNames.has(b.name))
  const removeBalanceItems = () => {
    const removeIndexes = new Set(balanceItems.map((b) => b.index))
    const amountOf = (kind) => {
      const found = balanceItems.find((b) => b.kind === kind && itemAmount(b.item) > 0)
      return found ? String(itemAmount(found.item)) : ''
    }
    if (statementBalance === '') setStatementBalance(amountOf('prior'))
    if (currentBalance === '') setCurrentBalance(amountOf('current'))
    // 당일 입고액이 잔액까지 더한 합계로 들어가 있으면 그만큼 뺀다. 이미 물건 값만 적혀 있으면 그대로 둔다.
    if (invoiceTotal !== '' && totalMismatch == null) {
      const removed = balanceItems.reduce(
        (sum, b) => sum + itemAmount(b.item) + (currentVendorVatSeparate && !matchesSupplyTotal ? itemVat(b.item) : 0),
        0,
      )
      setInvoiceTotal(String(Math.round((Number(invoiceTotal) - removed) * 100) / 100))
    }
    setItems((prev) => prev.filter((_, i) => !removeIndexes.has(i)))
  }

  // 명세표 안에서: 현잔액 = 전잔액 + 당일입고액이 맞는지 (1원 오차는 허용)
  const computedCurrentBalance =
    statementBalance !== '' && invoiceTotal !== ''
      ? Number(statementBalance) + Number(invoiceTotal) - Number(previousDayPayment || 0)
      : null
  const currentBalanceMismatch =
    currentBalance !== '' &&
    computedCurrentBalance != null &&
    Math.abs(Number(currentBalance) - computedCurrentBalance) > AMOUNT_TOLERANCE
      ? { computed: computedCurrentBalance, entered: Number(currentBalance) }
      : null

  // 명세표 사이: 이번 전잔액이 이 거래처의 직전 명세표 현잔액과 이어지는지 (직전 현잔액이 없으면 생략)
  // 전잔액은 양식에 따라 직전 현잔액 그대로(전일입금을 따로 빼는 양식)이거나, 그 사이 송금을 이미 뺀 값이다.
  // 어느 쪽과도 맞지 않을 때만 알려준다.
  const previousBalanceCandidates = previousBatchBalance
    ? [
        previousBatchBalance.balance,
        previousBatchBalance.balance - (previousBatchBalance.paidBetween ?? 0),
        previousBatchBalance.balance - Number(previousDayPayment || 0),
      ]
    : []
  const previousBalanceMismatch =
    previousBatchBalance != null &&
    statementBalance !== '' &&
    previousBalanceCandidates.every((c) => Math.abs(Number(statementBalance) - c) > AMOUNT_TOLERANCE)
      ? {
          previousDate: previousBatchBalance.date,
          previous: previousBatchBalance.balance,
          paidBetween: previousBatchBalance.paidBetween ?? 0,
          entered: Number(statementBalance),
        }
      : null

  // 이미 있는 물품명과 90% 이상 비슷하지만 완전히 같지는 않은 항목을 찾는다. 새 물품으로
  // 바로 저장하지 않고 먼저 확인받아서, 오타로 같은 품목이 여러 개로 쪼개지는 걸 막는다.
  const similarItemMatches = items
    .map((item, index) => {
      const typed = item.name.trim()
      if (!typed || itemNames.includes(typed)) return null
      const suggestion = findSimilarItemName(itemNames, typed)
      if (!suggestion) return null
      const key = `${typed}→${suggestion}`
      if (dismissedSimilarItems.has(key)) return null
      return { index, typed, suggestion, key }
    })
    .filter(Boolean)

  // 같은 거래처가 이 물품명을 예전엔 다른 단가 기준(단위)으로 입고했는지 확인한다. 다르면
  // 나중에 같은 물품이 단위만 다르게 두 개로 갈라지니, 저장 전에 맞출지 물어본다.
  const unitMismatchMatches = items
    .map((item, index) => {
      const typed = item.name.trim()
      if (!typed || !item.unit || !vendorId || vendorId === 'new') return null
      const pastRecords = itemNameRecords
        .filter((r) => r.vendor_id === vendorId && r.item_name === typed && r.unit)
        .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
      const last = pastRecords[0]
      if (!last || last.unit === item.unit) return null
      const key = `${typed}|${last.unit}|${item.unit}`
      if (dismissedUnitMismatches.has(key)) return null
      return { index, typed, lastUnit: last.unit, currentUnit: item.unit, key }
    })
    .filter(Boolean)

  const hasItemWarning =
    hasAmountMismatch || balanceItems.length > 0 || similarItemMatches.length > 0 || unitMismatchMatches.length > 0
  // 날짜 말고 남은 확인이 없으면 바로 저장하고, 있으면 날짜 확인만 기억해 둔다.
  const confirmDate = () => {
    setConfirmedDate(date)
    setError('')
    if (vendorId && items.length > 0 && !hasItemWarning) handleSave(false, true)
  }

  // 수량이 같은 물품의 평소 입고량보다 지나치게 많으면(사진 인식 오류·과다 주문) 행 아래에 확인 문구를 띄운다.
  const quantityWarningFor = (item) => {
    const typed = item.name.trim()
    if (!typed || item.quantity === '') return null
    const unit = item.unit || 'kg'
    const history = itemNameRecords.filter((r) => r.item_name === typed && r.unit === unit).map((r) => r.quantity)
    return unusualQuantity(history, item.quantity)
  }

  return (
    <div className="screen screen-wide">
      <div className="screen-header">
        <button type="button" className="link-btn" onClick={() => navigate('/menu')}>
          ← 메인 메뉴
        </button>
        <div className="page-title-row">
          <div>
            <h1>{editMode ? '입고 수정' : '입고 입력'}</h1>
            <p className="subtitle">
              {editMode
                ? `${store.name} · 저장된 명세표의 품목을 고쳐서 다시 저장해요`
                : `${store.name} · 거래명세표 사진을 올리면 자동으로 읽어드려요`}
            </p>
          </div>
          {isAdmin && (
            <div className="page-actions">
              <button type="button" className="action-btn" onClick={() => navigate('/price-alerts')}>
                🔔 단가 변동 알림함
              </button>
              <button type="button" className="action-btn" onClick={() => navigate('/vendors')}>
                🏪 거래처 관리
              </button>
            </div>
          )}
        </div>
      </div>

      {loadingEdit && <p className="hint">불러오는 중...</p>}

      <div className={`invoice-split${editMode ? ' invoice-split-single' : ''}`}>
        {!editMode && (
          <div className="panel invoice-photo">
            <h2 className="panel-title">📷 명세표 사진</h2>
            <div className="upload-btn-row">
              <label className="upload-btn">
                {previewUrl ? '다른 파일 선택' : '파일 선택'}
                <input type="file" accept="image/*" onChange={handleFileChange} hidden />
              </label>
              <label className="upload-btn">
                카메라로 촬영
                <input type="file" accept="image/*" capture="environment" onChange={handleFileChange} hidden />
              </label>
            </div>

            {previewUrl && (
              <div className="photo-preview">
                <img src={previewUrl} alt="거래명세표 미리보기" />
              </div>
            )}

            {previewUrl && (
              <button type="button" className="btn-primary" onClick={handleAnalyze} disabled={analyzing || analyzed}>
                {analyzing ? '분석 중...' : analyzed ? '분석완료' : '분석하기'}
              </button>
            )}
          </div>
        )}

        <div className="invoice-alerts">
          {error && <p className="error-text">{error}</p>}
          {saveMessage && <p className="success-text">{saveMessage}</p>}

          {duplicateWarning && (
            <div className="price-alert-box">
              <p className="price-alert-title">이미 입고된 내역이 있어요</p>
              <p className="hint">
                {duplicateWarning.vendorName} · {duplicateWarning.date}에 이미 저장된 입고 내역이 있습니다.{' '}
                {duplicateWarning.matchReason === 'balance'
                  ? `명세표 전잔액(${Math.round(duplicateWarning.balance).toLocaleString()}원)이 같아요.`
                  : `물품(${duplicateWarning.itemNames.join(', ')})이 겹쳐요.`}{' '}
                같은 사진을 다시 올린 게 아닌지 확인해주세요.
              </p>
              <div className="invoice-form">
                <button type="button" className="btn-secondary" onClick={() => setDuplicateWarning(null)}>
                  취소
                </button>
                <button type="button" className="btn-primary" onClick={() => handleSave(true)} disabled={saving}>
                  {saving ? '저장 중...' : '그래도 저장'}
                </button>
              </div>
            </div>
          )}

          {priceChanges.length > 0 && (
            <div className="price-alert-box">
              <p className="price-alert-title">단가가 변경된 품목이 있어요</p>
              <ul className="price-alert-list">
                {priceChanges.map((c) => {
                  const diff = c.newPrice - c.previousPrice
                  const pct = c.previousPrice !== 0 ? (diff / c.previousPrice) * 100 : null
                  const up = diff > 0
                  return (
                    <li key={c.itemName} className={up ? 'alert-up' : 'alert-down'}>
                      {c.itemName}: {c.previousPrice.toLocaleString()}원 → {c.newPrice.toLocaleString()}원
                      {pct !== null && ` (${up ? '▲' : '▼'}${Math.abs(pct).toFixed(1)}%)`}
                    </li>
                  )
                })}
              </ul>
            </div>
          )}

          {marginAlerts.length > 0 && (
            <div className="price-alert-box price-alert-box-danger">
              <p className="price-alert-title">⚠️ 이 단가 변동으로 원가율이 높아진 메뉴가 있어요</p>
              <ul className="price-alert-list">
                {marginAlerts.map((m) => (
                  <li key={m.menuName}>
                    <button
                      type="button"
                      className="inline-link"
                      onClick={() => navigate(`/cost/${encodeURIComponent(m.menuName)}`)}
                    >
                      {m.menuName}: 원가율 {m.ratio.toFixed(1)}%
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {similarVendorPrompt && (
            <div className="price-alert-box">
              <p className="price-alert-title">비슷한 거래처가 있어요</p>
              <p className="hint">
                "{similarVendorPrompt.newName}"과(와) 기존 거래처 "{similarVendorPrompt.existingVendor.name}"이(가) 같은 곳인가요?
              </p>
              <div className="invoice-form">
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    setVendorId('new')
                    setNewVendorName(similarVendorPrompt.newName)
                    setSimilarVendorPrompt(null)
                  }}
                >
                  아니요, 새 거래처예요
                </button>
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => {
                    setVendorId(similarVendorPrompt.existingVendor.id)
                    setNewVendorName('')
                    setSimilarVendorPrompt(null)
                  }}
                >
                  네, 같은 거래처예요
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="panel invoice-info">
          <h2 className="panel-title">🧾 명세표 정보</h2>
          <div className="field-grid">
            <div className="field">
              <label htmlFor="vendor">거래처</label>
              <select
                id="vendor"
                className="select select-block"
                value={vendorId}
                onChange={(e) => setVendorId(e.target.value)}
              >
                <option value="">거래처 선택...</option>
                {vendors.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
                <option value="new">+ 새 거래처 추가</option>
              </select>
              {currentVendorVatSeparate && (
                <p className="hint">
                  이 거래처는 부가세 별도 거래처예요. 각 품목의 "금액"은 부가세를 뺀 공급가액만 입력하면 돼요
                  (부가세는 부가세 칸에 따로).
                </p>
              )}
            </div>

            {vendorId === 'new' && (
              <div className="field">
                <label htmlFor="newVendor">새 거래처명</label>
                <input
                  id="newVendor"
                  className="input"
                  value={newVendorName}
                  onChange={(e) => setNewVendorName(e.target.value)}
                  placeholder="예: 국일농산"
                />
              </div>
            )}
            <div className="field">
              <label htmlFor="date">입고일</label>
              <input id="date" className="input" type="date" value={date} onChange={(e) => setDate(e.target.value)} />
            </div>
            <div className="field">
              <label htmlFor="statementBalance">명세표 전잔액(전일잔고, 전잔고, 전잔금, 미수금)</label>
              <AmountInput
                id="statementBalance"
                className="input"
                value={statementBalance}
                onChange={setStatementBalance}
                placeholder="예: 3,054,500"
              />
            </div>
            <div className="field">
              <label htmlFor="invoiceTotal">당일 입고액(당일합계, 출고금액, 출고액, 합계)</label>
              <AmountInput
                id="invoiceTotal"
                className="input"
                value={invoiceTotal}
                onChange={setInvoiceTotal}
                placeholder="예: 300,000"
              />
            </div>
            <div className="field">
              <label htmlFor="previousDayPayment">전일입금 (명세표에 있으면)</label>
              <AmountInput
                id="previousDayPayment"
                className="input"
                value={previousDayPayment}
                onChange={setPreviousDayPayment}
                placeholder="예: 5,000,000"
              />
              <p className="hint">
                "전잔액 + 당일 − 전일입금 = 현잔액" 양식이면 넣어주세요. 현잔액 확인에만 쓰고, 결제 기록은 따로 입력해요.
              </p>
            </div>
            <div className="field">
              <label htmlFor="currentBalance">명세표 현잔액(현잔고, 총잔금, 잔금, 총잔액, 총미수금)</label>
              <AmountInput
                id="currentBalance"
                className="input"
                value={currentBalance}
                onChange={setCurrentBalance}
                placeholder="예: 3,354,500"
              />
              {currentBalance === '' && (
                <p className="hint">명세표에 현잔액이 적혀 있다면 입력해보세요. 전잔액과 대조해서 확인해드려요.</p>
              )}
            </div>

            {!editMode && (
              <div className="field">
                <label className="toggle-row">
                  <input type="checkbox" checked={paidInFull} onChange={(e) => setPaidInFull(e.target.checked)} />
                  <span>이 거래 바로 결제 완료 (합계금액만큼 결제 기록도 자동으로 남겨요)</span>
                </label>
                {paidInFullSuggested && paidInFull && (
                  <p className="hint">지난번 입고 때 바로 결제한 거래처라 미리 체크해 뒀어요. 외상이면 체크를 풀어주세요.</p>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {dateIssue && (
        <div className={`price-alert-box${dateIssue.type === 'future' ? ' price-alert-box-danger' : ''}`}>
          <p className="price-alert-title">
            {dateIssue.type === 'future'
              ? `⚠️ 입고일이 미래 날짜예요 (${date})`
              : dateIssue.type === 'old'
                ? `⚠️ 입고일이 ${RECENT_DAYS}일보다 오래됐어요 (${date})`
                : '⚠️ 입고일을 넣어주세요'}
          </p>
          <p className="hint">
            {dateIssue.type === 'missing'
              ? '날짜가 없으면 오늘 입고한 것으로 계산돼요. 명세표에 적힌 날짜를 넣어주세요.'
              : '명세표에 적힌 날짜와 연도까지 맞는지 확인해주세요. 날짜가 틀리면 미지급금이 실제와 달라져요.'}
          </p>
          <div className="invoice-form">
            <button type="button" className="btn-secondary" onClick={confirmDate} disabled={saving}>
              {dateIssue.type === 'missing' ? '날짜 없이 저장' : '날짜 맞아요, 저장'}
            </button>
            {dateIssue.suggestion && (
              <button
                type="button"
                className="btn-primary"
                onClick={() => {
                  setDate(dateIssue.suggestion)
                  setConfirmedDate(dateIssue.suggestion)
                  setError('')
                }}
              >
                {dateIssue.suggestion}로 고치기
              </button>
            )}
          </div>
        </div>
      )}

      {balanceItems.length > 0 && (
        <div className="price-alert-box price-alert-box-danger">
          <p className="price-alert-title">⚠️ 물건이 아닌 잔액이 품목에 들어가 있어요</p>
          <ul className="price-alert-list">
            {balanceItems.map((b) => (
              <li key={b.index} className="alert-up">
                {b.name}: {Math.round(itemAmount(b.item)).toLocaleString()}원
              </li>
            ))}
          </ul>
          <p className="hint">
            그대로 저장하면 이미 밀려 있던 외상값이 새 입고로 한 번 더 잡혀요. 품목에서 빼면 비어 있는 잔액 칸에 옮겨 적고,
            당일 입고액도 물건 값만 남겨요.
          </p>
          <div className="invoice-form">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => setConfirmedItemNames((prev) => new Set([...prev, ...balanceItems.map((b) => b.name)]))}
            >
              실제 물품이에요
            </button>
            <button type="button" className="btn-primary" onClick={removeBalanceItems}>
              품목에서 빼기
            </button>
          </div>
        </div>
      )}

      {currentBalanceMismatch && (
        <div className="price-alert-box price-alert-box-danger">
          <p className="price-alert-title">⚠️ 현잔액이 맞지 않아요</p>
          <p className="hint">
            전잔액 + 당일입고액{previousDayPayment ? ' − 전일입금' : ''} ={' '}
            {Math.round(currentBalanceMismatch.computed).toLocaleString()}원인데, 입력하신 현잔액은{' '}
            {Math.round(currentBalanceMismatch.entered).toLocaleString()}원이에요.
          </p>
          {!previousDayPayment && currentBalanceMismatch.computed > currentBalanceMismatch.entered && (
            <p className="hint">
              명세표에 "전일입금"이 적혀 있다면 위 전일입금 칸에 넣어주세요. 그 금액만큼 차이 나는 게 정상이에요.
            </p>
          )}
        </div>
      )}

      {previousBalanceMismatch && (
        <div className="price-alert-box price-alert-box-danger">
          <p className="price-alert-title">⚠️ 직전 명세표와 이어지지 않아요</p>
          <p className="hint">
            {previousBalanceMismatch.previousDate} 명세표의 현잔액은{' '}
            {Math.round(previousBalanceMismatch.previous).toLocaleString()}원인데, 이번 전잔액은{' '}
            {Math.round(previousBalanceMismatch.entered).toLocaleString()}원이에요.
            {previousBalanceMismatch.paidBetween > 0 &&
              ` 그 사이 입력하신 결제 ${Math.round(previousBalanceMismatch.paidBetween).toLocaleString()}원을 빼도 맞지 않아요.`}{' '}
            그 사이 결제하신 게 더 있다면 "결제 입력"에 넣어주세요.
          </p>
        </div>
      )}

      {vatAmountFixes.length > 0 && (
        <div className="price-alert-box price-alert-box-danger">
          <p className="price-alert-title">
            {currentVendorVatSeparate
              ? `⚠️ 금액에 부가세가 이미 들어간 품목이 ${vatAmountFixes.length}개 있어요`
              : `⚠️ 공급가만 들어간 품목이 ${vatAmountFixes.length}개 있어요 (부가세 ${Math.round(vatAmountFixTotal).toLocaleString()}원 빠짐)`}
          </p>
          <ul className="price-alert-list">
            {vatAmountFixes.map((f) => (
              <li key={f.index}>
                {f.name}: {Math.round(f.from).toLocaleString()}원 → {Math.round(f.to).toLocaleString()}원
              </li>
            ))}
          </ul>
          <p className="hint">
            {currentVendorVatSeparate
              ? '부가세 별도 거래처는 금액에 공급가만 넣고 부가세는 부가세 칸에 따로 둬요.'
              : '명세표의 공급가 + 부가세 = 금액(맨 오른쪽 칸)이 품목 금액이에요. 수량 × 단가와도 맞아요.'}
          </p>
          <button type="button" className="btn-primary" onClick={applyVatAmountFixes}>
            {currentVendorVatSeparate ? '공급가로 모두 고치기' : '부가세 포함 금액으로 모두 고치기'}
          </button>
        </div>
      )}

      {hasAmountMismatch && (
        <div className="price-alert-box price-alert-box-danger">
          <p className="price-alert-title">⚠️ 금액이 맞지 않아요</p>
          <ul className="price-alert-list">
            {itemMismatches.map((m) => (
              <li key={m.name} className="alert-up">
                {m.name}: 수량×단가 {Math.round(m.expected).toLocaleString()}원 ≠ 입력된 금액{' '}
                {Math.round(m.actual).toLocaleString()}원
              </li>
            ))}
            {totalMismatch && (
              <li className="alert-up">
                품목 합계 {Math.round(totalMismatch.itemsSum).toLocaleString()}원 ≠ 당일 입고액{' '}
                {Math.round(totalMismatch.invoiceTotal).toLocaleString()}원
              </li>
            )}
          </ul>
          <p className="hint">
            품목의 수량·단가·금액이나 당일 입고액을 확인해서 맞춰주세요. 거래처가 자투리를 떼고 적은
            경우처럼 실제로 맞는 차이라면, 아래 버튼으로 그대로 저장할 수 있어요.
            {totalMismatch &&
              ` 그래도 저장하면 입고액은 명세표의 당일 입고액 ${Math.round(totalMismatch.invoiceTotal).toLocaleString()}원으로 저장돼요.`}
          </p>
          <button type="button" className="btn-secondary" onClick={() => handleSave()} disabled={saving}>
            {saving ? '저장 중...' : '차이 확인했어요, 그래도 저장'}
          </button>
        </div>
      )}

      {similarItemMatches.map((m) => (
        <div key={m.key} className="price-alert-box">
          <p className="price-alert-title">비슷한 물품이 있어요</p>
          <p className="hint">
            "{m.typed}"과(와) 기존 물품 "{m.suggestion}"이(가) 같은 물품인가요?
          </p>
          <div className="invoice-form">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => setDismissedSimilarItems((prev) => new Set(prev).add(m.key))}
            >
              아니요, 다른 물품이에요
            </button>
            <button type="button" className="btn-primary" onClick={() => updateItem(m.index, 'name', m.suggestion)}>
              네, 같은 물품이에요
            </button>
          </div>
        </div>
      ))}

      {unitMismatchMatches.map((m) => (
        <div key={m.key} className="price-alert-box">
          <p className="price-alert-title">단위가 지난번과 달라요</p>
          <p className="hint">
            "{m.typed}"을(를) 이 거래처에서 지난번엔 {UNIT_LABELS[m.lastUnit] ?? m.lastUnit} 기준으로 입고했는데, 이번엔{' '}
            {UNIT_LABELS[m.currentUnit] ?? m.currentUnit}로 입력하셨어요. 이대로 저장하면 같은 물품이 단위별로 두 개로
            나뉠 수 있어요.
          </p>
          <div className="invoice-form">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => setDismissedUnitMismatches((prev) => new Set(prev).add(m.key))}
            >
              그래도 {UNIT_LABELS[m.currentUnit] ?? m.currentUnit}로 저장
            </button>
            <button type="button" className="btn-primary" onClick={() => updateItem(m.index, 'unit', m.lastUnit)}>
              지난번과 같은 {UNIT_LABELS[m.lastUnit] ?? m.lastUnit}로 맞추기
            </button>
          </div>
        </div>
      ))}

      {items.length > 0 && (
        <div className="item-table-wrap">
          <div className="item-table">
            <div className="item-row item-row-head">
              <span>물품명</span>
              <span>단가 기준</span>
              <span>수량</span>
              <span>단가</span>
              <span>부가세</span>
              <span>금액</span>
              <span />
            </div>
            {items.map((item, index) => (
              <Fragment key={index}>
                <div className="item-row">
                <input
                  className="input"
                  value={item.name}
                  onChange={(e) => updateItem(index, 'name', e.target.value)}
                  onFocus={() => setFocusedNameIndex(index)}
                  onBlur={() => setFocusedNameIndex((cur) => (cur === index ? null : cur))}
                  placeholder="물품명"
                />
                <select
                  className="select"
                  value={item.unit || 'kg'}
                  onChange={(e) => updateItem(index, 'unit', e.target.value)}
                >
                  {Object.entries(UNIT_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
                <input
                  className="input"
                  inputMode="decimal"
                  value={item.quantity}
                  onChange={(e) => updateItem(index, 'quantity', e.target.value)}
                  placeholder="수량"
                />
                <AmountInput
                  className="input"
                  value={item.unitPrice}
                  onChange={(v) => updateItem(index, 'unitPrice', v)}
                  placeholder="단가"
                />
                <AmountInput
                  className="input"
                  value={item.vat}
                  onChange={(v) => updateItem(index, 'vat', v)}
                  placeholder="부가세"
                />
                <AmountInput
                  className="input"
                  value={item.amount}
                  onChange={(v) => updateItem(index, 'amount', v)}
                  placeholder="금액"
                />
                <button type="button" className="icon-btn" onClick={() => removeItem(index)} aria-label="행 삭제">
                  ✕
                </button>
                </div>
                {(() => {
                  const warn = quantityWarningFor(item)
                  if (!warn) return null
                  const unitLabel = UNIT_LABELS[item.unit || 'kg'] ?? ''
                  return (
                    <p className="cost-warning item-qty-warning">
                      ⚠️ 평소 입고량(약 {Math.round(warn.usual * 10) / 10}
                      {unitLabel})보다 {Math.round(warn.factor * 10) / 10}배 많아요. 수량이 맞는지 확인해 주세요.
                    </p>
                  )
                })()}
                {focusedNameIndex === index &&
                  autocompleteCandidates(item.name).length > 0 && (
                    <div className="preset-row item-name-suggestions">
                      {autocompleteCandidates(item.name).map((name) => (
                        <button
                          type="button"
                          key={name}
                          className="chip"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => updateItem(index, 'name', name)}
                        >
                          {name}
                        </button>
                      ))}
                    </div>
                  )}
              </Fragment>
            ))}
          </div>
        </div>
      )}

      <div className="invoice-form">
        <button type="button" className="btn-secondary" onClick={addItem}>
          + 품목 추가
        </button>
        {(vendorId || items.length > 0) && (
          <button
            type="button"
            className="btn-primary"
            onClick={() => handleSave()}
            disabled={saving || hasItemWarning || dateIssue != null}
          >
            {saving
              ? '저장 중...'
              : balanceItems.length > 0
                ? '품목에 들어간 잔액을 확인해주세요'
                : hasAmountMismatch
                  ? '금액을 맞춰주세요'
                  : similarItemMatches.length > 0
                    ? '물품명을 확인해주세요'
                    : unitMismatchMatches.length > 0
                      ? '단위를 확인해주세요'
                      : dateIssue
                        ? '입고일을 확인해주세요'
                        : editMode
                          ? '수정 저장'
                          : '저장'}
          </button>
        )}
        {editMode && (
          <button type="button" className="btn-secondary" onClick={goBack} disabled={saving}>
            취소
          </button>
        )}
      </div>

      {!editMode && <InvoiceHistory storeCode={store.code} refreshKey={historyKey} />}
    </div>
  )
}
