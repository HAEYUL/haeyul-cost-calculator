import { rowDateStr } from './rowDateStr'

// 명세표 사진 월별 내려받기: 달별로 묶기, 압축파일 안의 이름 정하기, 사진 받기.

// 사진이 있는 명세표를 입고일 기준 달('YYYY-MM')로 묶는다. 최근 달이 먼저.
export function groupPhotosByMonth(batches) {
  const byMonth = new Map()
  for (const b of batches) {
    if (!b.photo_path) continue
    const ym = rowDateStr(b).slice(0, 7)
    if (!byMonth.has(ym)) byMonth.set(ym, [])
    byMonth.get(ym).push(b)
  }
  return [...byMonth.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([ym, rows]) => ({ ym, rows }))
}

// 윈도우·맥 파일 이름에 쓸 수 없는 글자를 빼고, 너무 길면 자른다.
function safeName(text) {
  const clean = String(text ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return [...clean].slice(0, 40).join('').replace(/[. ]+$/, '')
}

// [{ path: 저장소 경로, name: '매장/2026-11-03_거래처_123,000원.jpg', date }]
// 매장 → 입고일 → 거래처 순서. 같은 날 같은 거래처·금액이 또 있으면 이름 뒤에 (2), (3)을 붙인다.
export function photoEntries(rows, { storeNames, vendorNames }) {
  const used = new Map()
  return rows
    .map((b) => {
      const day = rowDateStr(b)
      const store = safeName(storeNames.get(b.store_code) ?? b.store_code)
      const vendor = safeName(vendorNames.get(b.vendor_id)) || '거래처미상'
      const amount = Math.round(Number(b.total_amount) || 0).toLocaleString('en-US')
      return { path: b.photo_path, date: new Date(`${day}T12:00:00`), base: `${store}/${day}_${vendor}_${amount}원` }
    })
    .sort((a, b) => a.base.localeCompare(b.base, 'ko') || a.path.localeCompare(b.path))
    .map(({ path, date, base }) => {
      const n = (used.get(base) ?? 0) + 1
      used.set(base, n)
      return { path, date, name: `${base}${n > 1 ? ` (${n})` : ''}.jpg` }
    })
}

// 사진을 몇 장씩 동시에 받는다. 실패하면 한 번 더 해보고, 그래도 안 되면 failed에 담고 계속한다.
// download(path) → Uint8Array. isCancelled()가 true가 되면 멈춘다.
export async function fetchPhotos(entries, { download, onProgress, isCancelled = () => false, concurrency = 4 }) {
  const results = new Array(entries.length).fill(null)
  const failed = []
  let next = 0
  let done = 0
  const worker = async () => {
    while (next < entries.length && !isCancelled()) {
      const i = next
      next += 1
      const entry = entries[i]
      for (let attempt = 0; attempt < 2 && !results[i] && !isCancelled(); attempt += 1) {
        try {
          // eslint-disable-next-line no-await-in-loop
          results[i] = { name: entry.name, date: entry.date, data: await download(entry.path) }
        } catch (err) {
          if (attempt === 1) {
            console.error(entry.path, err)
            failed.push(entry)
          }
        }
      }
      done += 1
      onProgress?.(done)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, entries.length) }, worker))
  return { files: results.filter(Boolean), failed }
}
