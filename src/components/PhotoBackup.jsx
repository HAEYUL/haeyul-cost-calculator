import { useEffect, useRef, useState } from 'react'
import { useStore } from '../context/StoreContext'
import { supabase } from '../lib/supabaseClient'
import { monthLabel } from '../lib/dateRange'
import { fetchPhotos, groupPhotosByMonth, photoEntries } from '../lib/photoBackup'
import { zipParts } from '../lib/xlsxWriter'

async function downloadPhoto(path) {
  const { data, error } = await supabase.storage.from('invoice-photos').download(path)
  if (error) throw error
  return new Uint8Array(await data.arrayBuffer())
}

function saveBlob(filename, blob) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  // 큰 파일은 저장을 시작하는 데 시간이 걸릴 수 있어 넉넉히 뒤에 정리한다.
  setTimeout(() => URL.revokeObjectURL(url), 60 * 1000)
}

// 데이터 백업 화면 아래쪽: 명세표 원본 사진을 달별로 골라 ZIP 하나로 내려받는다.
export default function PhotoBackup() {
  const { store, stores } = useStore()
  const [batches, setBatches] = useState(null)
  const [vendorNames, setVendorNames] = useState(new Map())
  const [scope, setScope] = useState('all') // 'all' = 전체 매장, 'store' = 지금 보는 매장
  const [month, setMonth] = useState(null)
  const [progress, setProgress] = useState(null) // { done, total } — 내려받는 중일 때만
  const [error, setError] = useState('')
  const [result, setResult] = useState('')
  const cancelledRef = useRef(false)

  useEffect(() => {
    let ignore = false
    cancelledRef.current = false
    Promise.all([
      supabase
        .from('invoice_batches')
        .select('id, store_code, vendor_id, invoice_date, total_amount, photo_path, created_at')
        .not('photo_path', 'is', null),
      supabase.from('vendors').select('id, name'),
    ]).then(([batchRes, vendorRes]) => {
      if (ignore) return
      const err = batchRes.error ?? vendorRes.error
      if (err) {
        setError(`사진 목록을 불러오지 못했어요. (${err.message})`)
        return
      }
      setVendorNames(new Map((vendorRes.data ?? []).map((v) => [v.id, v.name])))
      setBatches(batchRes.data ?? [])
    })
    // 화면을 나가면 받던 것을 멈춘다.
    return () => {
      ignore = true
      cancelledRef.current = true
    }
  }, [])

  const scoped = (batches ?? []).filter((b) => scope === 'all' || b.store_code === store.code)
  const months = groupPhotosByMonth(scoped)
  const selected = months.find((m) => m.ym === month) ?? months[0]
  const busy = progress != null

  const pick = (fn) => {
    fn()
    setError('')
    setResult('')
  }

  const handleDownload = async () => {
    const { ym, rows } = selected
    const scopeName = scope === 'all' ? '전체매장' : store.name
    const entries = photoEntries(rows, { storeNames: new Map(stores.map((s) => [s.code, s.name])), vendorNames })
    cancelledRef.current = false
    setError('')
    setResult('')
    setProgress({ done: 0, total: entries.length })
    try {
      const { files, failed } = await fetchPhotos(entries, {
        download: downloadPhoto,
        onProgress: (done) => setProgress({ done, total: entries.length }),
        isCancelled: () => cancelledRef.current,
      })
      if (cancelledRef.current) return
      if (files.length === 0) {
        setError('사진을 한 장도 받지 못했어요. 인터넷 연결을 확인하고 다시 눌러주세요.')
        return
      }
      const blob = new Blob(zipParts(files), { type: 'application/zip' })
      saveBlob(`명세표사진_${scopeName}_${ym}.zip`, blob)
      const mb = (blob.size / 1024 / 1024).toFixed(1)
      setResult(`${monthLabel(ym)} 사진 ${files.length}장을 내려받았어요. (${mb}MB)`)
      if (failed.length > 0) {
        const names = failed.slice(0, 5).map((f) => f.name.replace(/\.jpg$/, ''))
        setError(
          `${failed.length}장은 받지 못해 압축파일에 빠져 있어요: ${names.join(', ')}${failed.length > 5 ? ' 외' : ''}. 다시 한 번 내려받아 주세요.`,
        )
      }
    } catch (err) {
      console.error(err)
      setError(`압축파일을 만들지 못했어요. PC에서 다시 해보세요. (${err.message})`)
    } finally {
      setProgress(null)
    }
  }

  return (
    <section style={{ marginTop: 32 }}>
      <h2>명세표 사진 월별 내려받기</h2>
      <p className="hint">
        사진은 Supabase 자동 백업에 들어가지 않아요. 한 달에 한 번 받아서 컴퓨터나 외장하드에 보관해두세요. 용량이 커서
        PC에서 받는 걸 추천드려요.
      </p>

      {batches == null && !error && <p className="hint">사진 목록을 불러오는 중...</p>}
      {batches != null && (
        <>
          <div className="toolbar-chips" style={{ marginTop: 12 }}>
            {[
              ['all', '전체 매장'],
              ['store', store.name],
            ].map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={scope === key ? 'chip chip-active' : 'chip'}
                aria-pressed={scope === key}
                onClick={() => pick(() => setScope(key))}
                disabled={busy}
              >
                {label}
              </button>
            ))}
          </div>

          {!selected && <p className="hint">저장된 명세표 사진이 없어요.</p>}
          {selected && (
            <>
              <div className="toolbar-chips" style={{ marginTop: 12 }}>
                {months.map(({ ym, rows }) => (
                  <button
                    key={ym}
                    type="button"
                    className={selected.ym === ym ? 'chip chip-active' : 'chip'}
                    aria-pressed={selected.ym === ym}
                    onClick={() => pick(() => setMonth(ym))}
                    disabled={busy}
                  >
                    {monthLabel(ym)} ({rows.length}장)
                  </button>
                ))}
              </div>
              <button type="button" className="btn-primary" style={{ marginTop: 16 }} onClick={handleDownload} disabled={busy}>
                {busy
                  ? `사진 받는 중... ${progress.done} / ${progress.total}장`
                  : `${monthLabel(selected.ym)} 사진 ${selected.rows.length}장 내려받기`}
              </button>
              {busy && (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    cancelledRef.current = true
                  }}
                >
                  취소
                </button>
              )}
            </>
          )}
        </>
      )}
      <div aria-live="polite">
        {result && <p className="hint">✓ {result}</p>}
        {error && <p className="error-text">{error}</p>}
      </div>
    </section>
  )
}
