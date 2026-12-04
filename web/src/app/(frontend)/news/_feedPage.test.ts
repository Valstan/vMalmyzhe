import { beforeEach, describe, expect, it, vi } from 'vitest'

// Правило «номер страницы пагинации ленты — или 404» — одно место
// (промт КАРМАНА #1218, второй проход).
//
// Причина. Правило «какая запись считается номером страницы» живёт в
// `lib/pageNumber.ts::parseFeedPageNumber`, а решение «а если такого номера
// нет — 404» было написано ещё и в двух маршрутах пагинации: в каждом лежал
// свой `pageOf` (`parseFeedPageNumber` + `notFound()`). Копия копии: правка в
// одной копии не доезжала в другую.
//
// Теперь оба маршрута берут помощника из `news/_feedPage.ts`, и сканер копий
// живёт в `lib/pageNumber.test.ts`.

const { notFound } = vi.hoisted(() => ({
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND')
  }),
}))

vi.mock('next/navigation', () => ({ notFound }))

import { requireFeedPageNumber } from './_feedPage'

describe('requireFeedPageNumber — номер страницы или 404', () => {
  beforeEach(() => {
    notFound.mockClear()
  })

  it('каноничный номер страницы возвращается', () => {
    expect(requireFeedPageNumber('2')).toBe(2)
    expect(requireFeedPageNumber('17')).toBe(17)
    expect(notFound).not.toHaveBeenCalled()
  })

  it('неканоничная запись номера — 404, а не второй адрес того же контента', () => {
    for (const raw of ['02', '2.0', '2e0', '0x10', ' 2 ', '+2']) {
      notFound.mockClear()
      expect(() => requireFeedPageNumber(raw)).toThrow('NEXT_NOT_FOUND')
      expect(notFound).toHaveBeenCalled()
    }
  })

  it('первая страница идёт отдельным адресом (/news) — здесь её нет', () => {
    expect(() => requireFeedPageNumber('1')).toThrow('NEXT_NOT_FOUND')
    expect(() => requireFeedPageNumber('0')).toThrow('NEXT_NOT_FOUND')
  })

  it('мусор и не-строка — 404', () => {
    expect(() => requireFeedPageNumber('')).toThrow('NEXT_NOT_FOUND')
    expect(() => requireFeedPageNumber(undefined)).toThrow('NEXT_NOT_FOUND')
  })
})
