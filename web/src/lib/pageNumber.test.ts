import { describe, expect, it } from 'vitest'

import { parseFeedPageNumber, parsePageNumber } from './pageNumber'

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

// Правило «номер страницы пагинации ленты» — одно на проект (промт КАРМАНА #789).
//
// Дубль: одинаковая проверка «каноничное целое И не меньше двух» жила в двух
// маршрутах (`/news/page/[n]` и `/news/section/[slug]/page/[n]`) — копия копии.
// Правка в одной не доезжала в другую: «первая страница идёт отдельным адресом»
// — правило одно, а проверяли его в двух местах.
describe('parseFeedPageNumber — номер страницы пагинации ленты', () => {
  it('принимает каноничные номера от второго', () => {
    expect(parseFeedPageNumber('2')).toBe(2)
    expect(parseFeedPageNumber('17')).toBe(17)
  })

  it('первая страница идёт отдельным адресом — здесь её нет', () => {
    expect(parseFeedPageNumber('1')).toBeUndefined()
    expect(parseFeedPageNumber('0')).toBeUndefined()
  })

  it('неканоничные записи отвергаются', () => {
    for (const raw of ['02', '2.0', '2e0', ' 2 ', '+2', '0x10', '', 'abc']) {
      expect(parseFeedPageNumber(raw), raw).toBeUndefined()
    }
  })

  it('мусор и не-строка — undefined', () => {
    expect(parseFeedPageNumber(undefined)).toBeUndefined()
    expect(parseFeedPageNumber(null)).toBeUndefined()
  })
})
