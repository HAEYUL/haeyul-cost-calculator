import { describe, expect, it, vi } from 'vitest'
import { fetchPhotos, groupPhotosByMonth, photoEntries } from './photoBackup'
import { zipParts, zipStore } from './xlsxWriter'

const batch = (id, extra = {}) => ({
  id,
  store_code: 'haeyul',
  vendor_id: 'v1',
  invoice_date: '2026-11-03',
  total_amount: 123000,
  photo_path: `haeyul/${id}.jpg`,
  created_at: '2026-12-01T03:00:00Z',
  ...extra,
})
const names = {
  storeNames: new Map([['haeyul', '해율만두전골'], ['gondre', '곤드레밥집']]),
  vendorNames: new Map([['v1', '대박/유통: "본점"']]),
}

describe('groupPhotosByMonth', () => {
  it('입고일 기준으로 묶고 최근 달이 먼저, 사진 없는 명세표는 뺀다', () => {
    const groups = groupPhotosByMonth([
      batch('a'),
      batch('b', { invoice_date: '2026-12-01' }),
      batch('c', { photo_path: null }),
      batch('d', { invoice_date: null }), // 입고일이 없으면 저장한 날
    ])
    expect(groups.map((g) => [g.ym, g.rows.map((r) => r.id)])).toEqual([
      ['2026-12', ['b', 'd']],
      ['2026-11', ['a']],
    ])
  })
})

describe('photoEntries', () => {
  it('매장 폴더/날짜_거래처_금액, 못 쓰는 글자 제거, 같은 이름은 번호를 붙인다', () => {
    const list = photoEntries(
      [batch('b'), batch('a'), batch('c', { store_code: 'gondre', vendor_id: 'none', total_amount: null })],
      names,
    )
    expect(list.map((e) => e.name)).toEqual([
      '곤드레밥집/2026-11-03_거래처미상_0원.jpg',
      '해율만두전골/2026-11-03_대박 유통 본점_123,000원.jpg',
      '해율만두전골/2026-11-03_대박 유통 본점_123,000원 (2).jpg',
    ])
    expect(list[1].path).toBe('haeyul/a.jpg')
  })
})

describe('fetchPhotos', () => {
  const entries = ['a', 'b', 'c', 'd', 'e'].map((p) => ({ path: p, name: `${p}.jpg` }))

  it('순서를 지키고, 한 번 실패는 다시 받고, 계속 실패하면 failed에 담는다', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const tries = {}
    const progress = []
    const { files, failed } = await fetchPhotos(entries, {
      download: async (p) => {
        tries[p] = (tries[p] ?? 0) + 1
        if (p === 'c' || (p === 'b' && tries[p] === 1)) throw new Error('x')
        return new Uint8Array([1])
      },
      onProgress: (n) => progress.push(n),
    })
    expect(files.map((f) => f.name)).toEqual(['a.jpg', 'b.jpg', 'd.jpg', 'e.jpg'])
    expect(failed.map((f) => f.path)).toEqual(['c'])
    expect(progress).toEqual([1, 2, 3, 4, 5])
  })

  it('취소하면 남은 사진은 받지 않는다', async () => {
    let count = 0
    await fetchPhotos(entries, {
      concurrency: 1,
      download: async () => {
        count += 1
        return new Uint8Array([1])
      },
      isCancelled: () => count >= 2,
    })
    expect(count).toBe(2)
  })
})

describe('zipParts', () => {
  it('조각을 이으면 zipStore와 같고 날짜가 들어간다', async () => {
    const files = [{ name: '가.jpg', data: new Uint8Array([1, 2, 3]), date: new Date(2026, 10, 3, 12, 0, 0) }]
    const joined = new Uint8Array(await new Blob(zipParts(files)).arrayBuffer())
    expect(joined).toEqual(zipStore(files))
    const day = new DataView(joined.buffer).getUint16(12, true)
    expect([(day >> 9) + 1980, (day >> 5) & 15, day & 31]).toEqual([2026, 11, 3])
  })
})
