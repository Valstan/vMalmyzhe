import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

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

// Правило «номера страницы нет — 404» — ОДНО место (промт КАРМАНА #1218,
// второй проход).
//
// Причина. Само правило «какая запись считается номером страницы» живёт в
// `lib/pageNumber.ts::parseFeedPageNumber` (промт КАРМАНА #789), а вот решение
// «а если номера нет — 404» было написано ЕЩЁ и в двух маршрутах пагинации: в
// каждом лежал свой `pageOf` (`parseFeedPageNumber` + `notFound()`). Копия копии:
// правка в одной копии не доезжала в другую, и каждый маршрут сам решал, что
// делать с мусорным номером.
//
// Теперь оба маршрута берут один общий помощник
// (`app/(frontend)/news/_feedPage.ts::requireFeedPageNumber`), а сканер ниже
// следит, чтобы копия не вернулась.

const srcDir = fileURLToPath(new URL('..', import.meta.url))

/** Все исходники проекта (без тестов) — рекурсивно по дереву `src`. */
const collectSources = (dir: string): string[] => {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = `${dir}/${entry.name}`
    if (entry.isDirectory()) {
      out.push(...collectSources(full))
      continue
    }
    if (!entry.name.endsWith('.ts') && !entry.name.endsWith('.tsx')) continue
    if (entry.name.endsWith('.test.ts') || entry.name.endsWith('.test.tsx')) continue
    out.push(full)
  }
  return out
}

const relative = (file: string): string =>
  file
    .slice(srcDir.length)
    .replace(/\\/g, '/')
    .replace(/^\//, '')

/** Признак, по которому сканер узнаёт копию правила «номера нет → 404». */
const PARSE_MARKER = 'parseFeedPageNumber('
const NOT_FOUND_MARKER = 'notFound('

/** Единственное место, где правило «номера нет → 404» живёт. */
const FEED_PAGE_HOME = 'app/(frontend)/news/_feedPage.ts'

describe('правило «номера страницы нет → 404» — одно место', () => {
  it('копии правила в маршрутах нет', () => {
    const offenders = collectSources(srcDir).filter((file) => {
      const text = readFileSync(file, 'utf8')
      return text.includes(PARSE_MARKER) && text.includes(NOT_FOUND_MARKER)
    })
    expect(offenders.map(relative).filter((f) => f !== FEED_PAGE_HOME)).toEqual([])
  })
})
