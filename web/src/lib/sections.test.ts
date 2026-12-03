import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { beforeEach, describe, expect, it, vi } from 'vitest'

// Рубрики — ОДНО место чтения на проект (промт КАРМАНА #928).
//
// Причина. Коллекцию `sections` читали ДВА места, и каждое — по-своему:
//
// - `lib/portal.ts::getSections` — `limit: 50, pagination: false`;
// - `lib/machineFeeds.ts::readFeedSections` — `limit: 100, pagination: false`.
//
// Одна коллекция — две реализации чтения, два молчаливых потолка, и оба
// обрезали выборку без единой ошибки: правило «выборка берётся целиком, а не
// первыми N» (lib/pagination.ts, промт КАРМАНА #911) до рубрик не доезжало.
// Правка в одной копии не доезжала до другой — ровно тот дефект («правка в
// одной копии — не правка, а расхождение»), который проект закрывал уже
// несколько раз (#875 — адреса ленты, #895 — отбор документов для ссылок на
// медиа, #911 — сам постраничный сбор).
//
// Теперь чтение рубрик — одно место (`lib/sections.ts`) и одно правило:
// целиком, постранично, без молчаливого обрезания.

const { find } = vi.hoisted(() => ({ find: vi.fn() }))

vi.mock('payload', () => ({
  getPayload: vi.fn(async () => ({ find })),
}))
// @payload-config — алиас tsconfig на конфиг Payload; в юнит-тестах он не
// нужен (иначе тянется за БД), поэтому подменяем пустым.
vi.mock('@payload-config', () => ({ default: {} }))

import type { Payload } from 'payload'

import { readFeedSections } from './machineFeeds'
import { getSections } from './portal'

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

/** Рубрик заведомо больше прежних молчаливых потолков (50 и 100). */
const SECTION_COUNT = 120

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
      title: `Рубрика ${i + 1}`,
      slug: `rubrika-${i + 1}`,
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

describe('чтение рубрик', () => {
  beforeEach(() => {
    find.mockReset()
  })

  it('сайт читает все рубрики — без молчаливого обрезания', async () => {
    // Раньше: `limit: 50, pagination: false` — то есть 120-я рубрика просто
    // не попадала в меню, и никто об этом не узнавал.
    find.mockImplementation(fakeFind(SECTION_COUNT))

    const sections = await getSections()

    expect(sections).toHaveLength(SECTION_COUNT)
  })

  it('машинный канал читает все рубрики — без молчаливого обрезания', async () => {
    // Раньше: `limit: 100, pagination: false` — то же обрезание, только с
    // другим числом: копия копии.
    find.mockImplementation(fakeFind(SECTION_COUNT))

    const sections = await readFeedSections({ find } as unknown as Payload)

    expect(sections).toHaveLength(SECTION_COUNT)
  })
})

/**
 * Читает ли файл коллекцию рубрик ЦЕЛИКОМ (без фильтра `where`).
 *
 * Точечный поиск рубрики по slug (`where: { slug: ... }`) — другое правило
 * («есть такая рубрика?»), и он остаётся у потребителя.
 */
const readsWholeCollection = (text: string): boolean => {
  const marker = "collection: 'sections'"
  let at = text.indexOf(marker)
  while (at !== -1) {
    if (!text.slice(at, at + 200).includes('where:')) return true
    at = text.indexOf(marker, at + 1)
  }
  return false
}

describe('рубрики — одно место на проект', () => {
  it('коллекцию рубрик читает один модуль, а не каждый потребитель сам', () => {
    // Сайт, llms.txt и карта сайта берут чтение из общего места, а не держат
    // свою копию запроса.
    const offenders = collectSources(srcDir).filter((file) =>
      readsWholeCollection(readFileSync(file, 'utf8')),
    )

    expect(offenders.map(relative)).toEqual(['lib/sections.ts'])
  })

  it('в проекте нет выборки с pagination: false — молчаливого обрезания быть не должно', () => {
    // `pagination: false` + `limit: N` — это «первые N документов», то есть
    // молчаливое обрезание: документ за пределом просто исчезает из выдачи.
    const offenders = collectSources(srcDir).filter((file) =>
      codeOf(file).includes('pagination: false'),
    )

    expect(offenders.map(relative)).toEqual([])
  })
})
