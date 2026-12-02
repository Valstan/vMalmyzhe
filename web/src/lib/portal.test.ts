import { beforeEach, describe, expect, it, vi } from 'vitest'

// Чтение рубрики: сбой БД не должен выглядеть как «такой рубрики нет».
//
// Причина (промт КАРМАНА #725). Правило «сбой чтения на detail-странице кидает,
// а не даёт ложный 404» живёт в lib/withRetry.ts и работает на странице
// новости и на статической странице: там ошибка ПРОБРАСЫВАЕТСЯ, и Next не
// кэширует ложный 404 под ISR.
//
// А чтение рубрики было единственным исключением: getSectionBySlug глотал
// ошибку и отдавал null, а страница рубрики трактовала null как «рубрики нет»
// → notFound() → ЛОЖНЫЙ 404, закэшированный ISR'ом на минуту. То есть
// минутный сбой БД уводил целую рубрику в 404 — ровно то, чего правило
// требовало не допускать.
//
// Правило разбора одно: сбой — пробрасывается; «нет такой рубрики» — null.

const { find } = vi.hoisted(() => ({
  find: vi.fn(),
}))

vi.mock('payload', () => ({
  getPayload: vi.fn(async () => ({ find })),
}))
// @payload-config — алиас tsconfig на конфиг Payload; в юнит-тестах он не
// нужен (иначе тянется за БД), поэтому подменяем пустым.
vi.mock('@payload-config', () => ({ default: {} }))

import { findPosts, getSectionBySlug, getSections } from './portal'

describe('чтение рубрики', () => {
  beforeEach(() => {
    find.mockReset()
  })

  it('рубрики нет — null (страница решает сама, что это 404)', async () => {
    find.mockResolvedValue({ docs: [] })

    await expect(getSectionBySlug('net-takoy')).resolves.toBeNull()
  })

  it('сбой чтения — ошибка пробрасывается, а не null', async () => {
    // Прежде здесь был `degraded(...)` → null → страница рубрики отвечала
    // 404 и ISR его кэшировал.
    find.mockRejectedValue(new Error('ECONNREFUSED 127.0.0.1:5432'))

    await expect(getSectionBySlug('novosti')).rejects.toThrow('ECONNREFUSED')
  })
})

describe('список рубрик', () => {
  beforeEach(() => {
    find.mockReset()
  })

  it('сбой чтения списка — мягкая деградация к пустому (страница жива)', async () => {
    // Список — не detail: одна сбойная выборка не должна ронять страницу.
    find.mockRejectedValue(new Error('ECONNREFUSED'))

    await expect(getSections()).resolves.toEqual([])
  })
})

// Чтение ленты: «постов нет» и «ленту не прочитало» — РАЗНЫЕ вещи.
//
// Причина (промт КАРМАНА #789). Правило «сбой на detail-странице кидает, а не
// даёт ложный 404» (lib/withRetry.ts) применялось к рубрике, но не к самой
// ленте: `findPosts` глотал ошибку и отдавал пустой список — неотличимо от
// «постов нет». Страница пагинации решала по пустому списку «страницы нет» →
// notFound() → ЛОЖНЫЙ 404, закэшированный ISR'ом на минуту. А главная и поиск
// показывали при этом «редакция готовит первые новости» и «ничего не нашлось»
// — то есть говорили неправду о содержимом сайта.
//
// Правило одно на проект: чтение ленты сообщает, ЧТО произошло — «постов нет»
// (failed: false) или «не прочиталось» (failed: true).
describe('чтение ленты', () => {
  beforeEach(() => {
    find.mockReset()
  })

  it('успешное чтение — failed: false (это «постов нет», а не сбой)', async () => {
    find.mockResolvedValue({ docs: [], totalPages: 0, totalDocs: 0 })

    const res = await findPosts()
    expect(res.failed).toBe(false)
  })

  it('сбой чтения — failed: true, а не «постов нет»', async () => {
    find.mockRejectedValue(new Error('ECONNREFUSED 127.0.0.1:5432'))

    const res = await findPosts()
    expect(res.failed).toBe(true)
    expect(res.docs).toEqual([])
  })
})
