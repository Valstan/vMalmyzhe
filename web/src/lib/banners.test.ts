import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { beforeEach, describe, expect, it, vi } from 'vitest'

// Баннеры — ОДНО место чтения на проект (промт КАРМАНА #963).
//
// Причина. Витрина читала коллекцию баннеров СВОИМ запросом с молчаливым
// потолком `limit: 10`: баннеры зоны за пределом десяти просто исчезали с
// витрины, без единой ошибки. Правило «выборка берётся целиком, постранично,
// молчаливого обрезания быть не должно» (lib/pagination.ts, промт КАРМАНА
// #911) до баннеров не доезжало — ровно как до рубрик до промта КАРМАНА #928.
//
// Сканер молчаливого обрезания (lib/sections.test.ts) ловил только
// `pagination: false`; выборка с обычной пагинацией и `limit: N` проходила мимо
// него: `find` отдаёт первую страницу и тихо молчит про остальные.

const { find } = vi.hoisted(() => ({ find: vi.fn() }))

vi.mock('payload', () => ({
  getPayload: vi.fn(async () => ({ find })),
}))
// @payload-config — алиас tsconfig на конфиг Payload; в юнит-тестах он не
// нужен (иначе тянется за БД), поэтому подменяем пустым.
vi.mock('@payload-config', () => ({ default: {} }))

import { getBanners } from './portal'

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

/** Код (без комментариев): сканер ищет правило, а не упоминание о нём. */
const codeOf = (file: string): string =>
  readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter((line) => {
      const trimmed = line.trim()
      return !trimmed.startsWith('//') && !trimmed.startsWith('*') && !trimmed.startsWith('/*')
    })
    .join('\n')

/** Баннеров заведомо больше прежнего молчаливого потолка (10). */
const BANNER_COUNT = 25

/**
 * `find` как в Payload: уважает `limit` и пагинацию.
 *
 * Мок не подменяет «ответ базы» — он повторяет её поведение, иначе тест
 * проверял бы сам мок, а не правило.
 */
const fakeFind = (count: number) =>
  vi.fn(async (opts: { limit?: number; page?: number; pagination?: boolean }) => {
    const all = Array.from({ length: count }, (_, i) => ({
      id: i + 1,
      title: `Баннер ${i + 1}`,
      zone: 'header',
      link: `https://example.test/${i + 1}`,
    }))
    const limit = opts.limit ?? 10
    if (opts.pagination === false) {
      return { docs: all.slice(0, limit), totalPages: 1, totalDocs: all.length }
    }
    const page = opts.page ?? 1
    const totalPages = Math.max(1, Math.ceil(all.length / limit))
    const start = (page - 1) * limit
    return { docs: all.slice(start, start + limit), totalPages, totalDocs: all.length }
  })

describe('чтение баннеров', () => {
  beforeEach(() => {
    find.mockReset()
  })

  it('витрина отдаёт все баннеры зоны — без молчаливого обрезания', async () => {
    // Раньше: `limit: 10` — то есть 11-й баннер зоны просто не попадал на
    // витрину, и никто об этом не узнавал.
    find.mockImplementation(fakeFind(BANNER_COUNT))

    const banners = await getBanners('header')

    expect(banners).toHaveLength(BANNER_COUNT)
  })
})

describe('баннеры — без молчаливого обрезания', () => {
  it('в проекте нет выборки коллекции с молчаливым потолком — обрезания быть не должно', () => {
    // Выборка с `limit: N` (N > 1) и обычной пагинацией — это «первые N
    // документов»: `find` отдаёт первую страницу и молчит про остальные.
    // Точечный поиск одного документа (`limit: 1`) — другое правило, он
    // остаётся; постраничный сбор — только через общее правило
    // (lib/pagination.ts).
    //
    // Раньше витрина читала баннеры именно так: `limit: 10` — и одиннадцатый
    // баннер зоны просто не появлялся, без единой ошибки.
    const offenders = collectSources(srcDir).filter((file) => {
      const code = codeOf(file)
      if (!code.includes("collection: '")) return false
      const limits = [...code.matchAll(/limit:\s*(\d+)/g)].map((m) => Number(m[1]))
      if (!limits.some((limit) => limit > 1)) return false
      return !code.includes('readAllPages') && !code.includes('PAGE_SIZE')
    })

    expect(offenders.map(relative)).toEqual([])
  })
})
