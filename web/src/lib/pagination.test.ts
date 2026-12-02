import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { PAGE_SIZE, pagesOf, readAllPages } from './pagination'

// Постраничный сбор документов Payload — ОДНО место на проект
// (промт КАРМАНА #911).
//
// Причина. Правило «берём ВСЕ страницы, а не первые N» было написано ДВАЖДЫ:
// в `lib/mediaReferences.ts` и в `lib/machineFeeds.ts` — копия копии: свой
// `PAGE_SIZE`, свой `pagesOf`, свой цикл. Пока это копии, правка в одной не
// доезжает в другую — ровно тот дефект («правка в одной копии — не правка, а
// расхождение»), который проект уже закрывал дважды (#875 — адреса ленты,
// #895 — отбор документов для ссылок на медиа).
//
// Правило живёт в `lib/pagination.ts`, потребители берут его оттуда. Сканер
// ниже следит, чтобы копия не вернулась.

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

/** Признак, по которому сканер узнаёт второе перечисление правила. */
const MARKERS = ['const PAGE_SIZE =', 'const pagesOf =']

const relative = (file: string): string =>
  file
    .slice(srcDir.length)
    .replace(/\\/g, '/')
    .replace(/^\//, '')

describe('постраничный сбор — одно место', () => {
  it('правило не переписано вторым местом', () => {
    const offenders = collectSources(srcDir).filter((file) => {
      const text = readFileSync(file, 'utf8')
      return MARKERS.some((marker) => text.includes(marker))
    })
    // Своё место — `lib/pagination.ts`; всё остальное — копия.
    expect(offenders.map(relative).filter((f) => f !== 'lib/pagination.ts')).toEqual([])
  })

  it('размер страницы и счётчик страниц — общие для проекта', () => {
    expect(PAGE_SIZE).toBe(500)
    expect(pagesOf({ totalPages: 3 })).toBe(3)
  })

  it('страница сбора читает все страницы, а не первую', async () => {
    const seen: number[] = []
    const docs = await readAllPages<{ id: number }>(async (page) => {
      seen.push(page)
      return page === 1 ? { docs: [{ id: 1 }], totalPages: 2 } : { docs: [{ id: 2 }], totalPages: 2 }
    })
    expect(docs.map((d) => d.id)).toEqual([1, 2])
    expect(seen).toEqual([1, 2])
  })

  it('без счётчика страниц читается одна страница (чтобы не крутить цикл вечно)', async () => {
    const docs = await readAllPages<{ id: number }>(async () => ({ docs: [{ id: 1 }] }))
    expect(docs.map((d) => d.id)).toEqual([1])
    expect(pagesOf({})).toBe(1)
    expect(pagesOf({ totalPages: 0 })).toBe(1)
  })
})
