import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import * as format from './format'

// Дата новости — ОДНО правило на проект.
//
// Причина (промт КАРМАНА #554). Правило «какая дата у новости» было написано
// дважды и разошлось:
//
//   * сайт (`formatPostDate`) считал дату в часовом поясе СЕРВЕРА —
//     `toLocaleDateString` без `timeZone` берёт пояс процесса; на проде это была
//     Москва, но правило зависело от того, ГДЕ запущен сервер;
//   * llms.txt резал ту же дату по-UTC (`slice(0, 10)` от ISO-строки).
//
// Для вечернего поста это РАЗНЫЕ числа. Пост от 00:30 по московскому — это
// 2026-12-01T21:30Z: сайт показывал «2 декабря 2026 г.», а llms.txt писал
// «2026-12-01». Читатель и машина видели разные даты одной и той же новости.
//
// Теперь правило одно и явное: дата новости — по московскому времени (Малмыж),
// и на сайте, и в llms.txt.

// Проверка не должна зависеть от TZ машины: иначе она была бы «зелёной» на
// боксе владельца (Москва) и «красной» в CI (UTC) — то есть ловила бы не
// дефект, а место прогона. Поэтому TZ выставляется явно.
//
// ⚠️ Именно присваиванием `process.env.TZ`, а не через `vi.stubEnv`: Node
// перечитывает часовой пояс по умолчанию только при обычном присваивании
// (через сеттер process.env), а `stubEnv` подменяет свойство в обход сеттера —
// иNode продолжал считать в московском времени. Проверено пробой.
const ORIGINAL_TZ = process.env.TZ

describe('дата новости', () => {
  beforeEach(() => {
    process.env.TZ = 'UTC'
  })

  afterEach(() => {
    if (ORIGINAL_TZ === undefined) delete process.env.TZ
    else process.env.TZ = ORIGINAL_TZ
  })

  it('считается по московскому времени, а не по времени сервера', () => {
    // Пост от 00:30 МСК = 2026-12-01T21:30Z. В московском времени это уже
    // 2 декабря, и читатель должен видеть «2 декабря», а не «1 декабря».
    expect(format.formatPostDate('2026-12-01T21:30:00.000Z')).toContain('2 декабря 2026')
  })

  it('полдень московского времени — та же дата, что и по-UTC', () => {
    expect(format.formatPostDate('2026-12-01T12:00:00.000Z')).toContain('1 декабря 2026')
  })

  it('llms.txt и сайт показывают одну и ту же дату', () => {
    // Тот же вечерний пост: llms.txt раньше писал «2026-12-01» (это UTC),
    // а сайт показывал «2 декабря 2026 г.» (это Москва).
    expect(format.postDateIso('2026-12-01T21:30:00.000Z')).toBe('2026-12-02')
  })

  it('дата без времени (как в источнике) — тот же день', () => {
    expect(format.postDateIso('2026-12-01')).toBe('2026-12-01')
    expect(format.formatPostDate('2026-12-01')).toContain('1 декабря 2026')
  })

  it('пустое и негодное значение — пустая строка', () => {
    expect(format.formatPostDate('')).toBe('')
    expect(format.formatPostDate(null)).toBe('')
    expect(format.formatPostDate(undefined)).toBe('')
    expect(format.formatPostDate('не дата')).toBe('')
    expect(format.postDateIso('')).toBe('')
    expect(format.postDateIso(undefined)).toBe('')
  })
})

// «Какая дата у новости видна человеку» — ОДНО место на проект.
//
// Причина (промт КАРМАНА #1079). Выбор одного из двух полей («Дата новости»
// или, если её нет, «Дата публикации») был написан ШЕСТЬЮ: карточка ленты,
// страница новости — подпись, OpenGraph и JSON-LD, RSS и llms.txt. Копия
// копии: правка в одной копии не доезжает до другой — ровно тот класс, который
// проект закрывал уже четыре раза (#875 — адреса ленты, #911 — постраничный
// сбор, #963 — чтение баннеров, #1031 — адреса в строке журнала).
//
// Правило живёт в `lib/format.ts::postVisibleDate`, потребители берут его
// оттуда. Сканер ниже следит, чтобы копия не вернулась.

describe('видимая дата новости — одно место', () => {
  it('берётся «Дата новости», а если её нет — «Дата публикации»', () => {
    expect(format.postVisibleDate({ date: '2026-12-02T08:00:00.000Z' })).toBe(
      '2026-12-02T08:00:00.000Z',
    )
    expect(
      format.postVisibleDate({
        date: null,
        publishedAt: '2026-12-02T08:00:00.000Z',
      }),
    ).toBe('2026-12-02T08:00:00.000Z')
  })

  it('нет ни одной из дат — пусто, а не «сегодня»', () => {
    expect(format.postVisibleDate({})).toBeNull()
    expect(format.postVisibleDate({ date: null, publishedAt: null })).toBeNull()
  })

  it('выбор даты не написан вручную нигде, кроме lib/format.ts', () => {
    expect(copiesOfVisibleDate()).toEqual([])
  })
})

// Сканер копий. Признак копии — строка исходника, где рядом стоят `.date` и
// `.publishedAt` и оператор выбора (`||`/`??`): то есть дата выбрана руками.
// Само правило живёт в `lib/format.ts` — оно исключено.
const srcDir = fileURLToPath(new URL('..', import.meta.url))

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
  file.slice(srcDir.length).replace(/\\/g, '/').replace(/^\//, '')

const copiesOfVisibleDate = (): string[] => {
  const offenders: string[] = []
  for (const file of collectSources(srcDir)) {
    const rel = relative(file)
    if (rel === 'lib/format.ts') continue
    const text = readFileSync(file, 'utf8')
    for (const line of text.split('\n')) {
      if (!/\.date\b/.test(line)) continue
      if (!/\.publishedAt\b/.test(line)) continue
      if (!/\|\||\?\?/.test(line)) continue
      offenders.push(rel)
      break
    }
  }
  return offenders
}

