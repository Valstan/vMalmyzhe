import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { beforeEach, describe, expect, it, vi } from 'vitest'

// Правило «сбросить адрес и сказать об этом в журнале» — ОДНО место на проект
// (промт КАРМАНА #1282).
//
// Причина. Правило было написано ЧЕТЫРЕ раза (hooks/feedPaths.ts,
// hooks/revalidatePageDoc.ts, hooks/revalidateSiteContent.ts — дважды), и все
// четыре копии писали строку УСПЕХА ДО самого сброса, а отказ сброса глотался
// молча (`lib/safeRevalidate.ts`).
//
// Что из этого следует. Журнал утверждал «сбросил» — даже когда сброса не
// было: правка контента могла не попасть на сайт (кэш живёт до `revalidate =
// 60`), и узнать об этом можно было только глазами владельца. Ровно тот класс,
// что проект закрывает для сбоя чтения базы (`lib/withRetry.ts::degraded`:
// «без строки в журнале полное падение выглядит как "на портале просто пусто"»).
//
// Правило теперь одно: сначала сброс, потом строка; успешная — если сброс
// прошёл, отказ — отдельной строкой с перечислением адресов, которые не
// сбросились. Поведение (сам сброс кэша) прежнее.

const { safeRevalidatePath } = vi.hoisted(() => ({
  safeRevalidatePath: vi.fn((_path: string, _type?: 'layout' | 'page') => true),
}))

vi.mock('../lib/safeRevalidate', () => ({ safeRevalidatePath }))

import { revalidatePaths } from './revalidatePaths'

const hooksDir = fileURLToPath(new URL('.', import.meta.url))

describe('сброс ISR-кэша: строка журнала говорит правду', () => {
  const info = vi.fn()
  const warn = vi.fn()
  const payload = { logger: { info, warn } }

  beforeEach(() => {
    safeRevalidatePath.mockReset()
    safeRevalidatePath.mockImplementation(() => true)
    info.mockClear()
    warn.mockClear()
  })

  it('строка успеха пишется ПОСЛЕ сброса, а не до него', () => {
    // Прежде строка писалась ДО сброса: журнал говорил «сбросил» даже когда
    // сброса не было.
    const order: string[] = []
    safeRevalidatePath.mockImplementation(() => {
      order.push('сброс')
      return true
    })
    info.mockImplementation(() => {
      order.push('журнал')
    })

    revalidatePaths(payload as never, 'posts', ['/news', '/'])

    expect(order[0]).toBe('сброс')
    expect(order).toContain('журнал')
  })

  it('отказ сброса — отдельная строка, а не «сбросил»', () => {
    safeRevalidatePath.mockImplementation(() => false)

    revalidatePaths(payload as never, 'posts', ['/news', '/'])

    const failures = warn.mock.calls.map((args) => String(args[0])).join('\n')
    expect(failures).toContain('сброс НЕ удался')
    // Адреса, которые не сбросились, названы — иначе отказ нечем разобрать.
    expect(failures).toContain('/news')
    // Строки успеха при отказе быть не должно: она и была ложью.
    expect(info.mock.calls.map((args) => String(args[0])).join('\n')).not.toContain('/news')
  })

  it('часть адресов сбросилась, часть — нет: названы именно неудачные', () => {
    safeRevalidatePath.mockImplementation((path: string) => path !== '/news')

    revalidatePaths(payload as never, 'posts', ['/news', '/'])

    const failures = warn.mock.calls.map((args) => String(args[0])).join('\n')
    // Назван только тот адрес, который не сбросился.
    expect(failures.trim().endsWith(': /news')).toBe(true)
  })

  it('все адреса сбросились — строка успеха прежняя', () => {
    safeRevalidatePath.mockImplementation(() => true)

    revalidatePaths(payload as never, 'posts', ['/news', '/'])

    const messages = info.mock.calls.map((args) => String(args[0])).join('\n')
    expect(messages).toContain('/news')
    expect(messages).toContain('posts')
    expect(warn).not.toHaveBeenCalled()
  })
})

describe('правило сброса — одно место на проект', () => {
  it('сброс адреса и строка журнала не переписаны ещё где-то', () => {
    // Сканер копий: `safeRevalidatePath` звать может только общий помощник.
    // Прежде его звали три файла, и в каждом была своя строка журнала — то
    // же «правка в одной копии не доезжает до другой», что проект закрывает
    // для адресов ленты (#875) и сброса кэша (#1240).
    //
    // Комментарии не в счёт: упоминание помощника в комментарии копией
    // правила не является (да и было: в `revalidatePortal.ts` осталась
    // историческая запись про прежний прямой вызов).
    const offenders: string[] = []
    for (const file of readdirSync(hooksDir)) {
      if (!file.endsWith('.ts')) continue
      if (file === 'revalidatePaths.ts' || file.endsWith('.test.ts')) continue
      const code = readFileSync(`${hooksDir}${file}`, 'utf8')
        .split('\n')
        .filter((line) => {
          const trimmed = line.trim()
          return !trimmed.startsWith('//') && !trimmed.startsWith('*') && !trimmed.startsWith('/*')
        })
        .join('\n')
      if (code.includes('safeRevalidatePath(')) {
        offenders.push(file)
      }
    }
    expect(offenders).toEqual([])
  })
})
