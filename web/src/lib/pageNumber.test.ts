import { describe, expect, it } from 'vitest'

import { parsePageNumber } from './pageNumber'

// Номер страницы пагинации — только каноничная запись (промт КАРМАНА #422).
//
// Причина: номер страницы брался как `Number(n)`. Он принимает «02», «2.0»,
// «2e0», « 2 », «+2» — и тот же контент отдавался по разным адресам (дубли
// для робота и для счётчиков просмотров). Хуже: «0x10» — это 16-я страница,
// а «2e0» — 1000-я. Таких адресов бесконечно много, и каждый отдавал 200.

describe('parsePageNumber — каноничный номер страницы', () => {
  it('обычные номера принимаются', () => {
    expect(parsePageNumber('2')).toBe(2)
    expect(parsePageNumber('17')).toBe(17)
    expect(parsePageNumber('100')).toBe(100)
  })

  it('неканоничные записи отвергаются', () => {
    const rejected = ['02', '2.0', '2e0', ' 2 ', '+2', '0x10', '2abc', '', '-2', '2,0', '2.00']
    for (const raw of rejected) {
      expect(parsePageNumber(raw), raw).toBeUndefined()
    }
  })

  it('мусор и не-строка — undefined', () => {
    expect(parsePageNumber(undefined)).toBeUndefined()
    expect(parsePageNumber(null)).toBeUndefined()
    expect(parsePageNumber(2 as unknown as string)).toBeUndefined()
  })

  it('огромное число — undefined, а не бесконечность', () => {
    expect(parsePageNumber('9'.repeat(30))).toBeUndefined()
  })
})
