import { describe, expect, it } from 'vitest'

import { populatePublishedAt } from './populatePublishedAt'

// Дата публикации документа.
//
// Дефект: условие «в запросе нет publishedAt» проверяло ВХОДЯЩИЕ данные, а не
// документ. При правке новости в админке поле «Дата публикации» в запросе не
// приходит — и хук ставил дату заново, то есть каждая правка переписывала дату
// публикации на «сейчас».

type Args = {
  data?: Record<string, unknown>
  operation: 'create' | 'update'
  originalDoc?: { publishedAt?: string | null }
}

const run = ({ data = {}, operation, originalDoc }: Args) =>
  populatePublishedAt({
    data,
    operation,
    originalDoc,
    // req.data — входящие данные запроса; Payload кладёт туда же, что и data.
    req: { data },
  } as unknown as Parameters<typeof populatePublishedAt>[0])

describe('populatePublishedAt', () => {
  it('при создании проставляет дату публикации', () => {
    const out = run({ operation: 'create' })

    expect(out.publishedAt).toBeInstanceOf(Date)
  })

  it('при создании не трогает заданную дату', () => {
    const out = run({ operation: 'create', data: { publishedAt: '2026-01-02T03:04:05.000Z' } })

    expect(out.publishedAt).toBe('2026-01-02T03:04:05.000Z')
  })

  it('при правке НЕ перетирает дату публикации документа', () => {
    const out = run({
      operation: 'update',
      data: { title: 'Правленый заголовок' },
      originalDoc: { publishedAt: '2026-01-02T03:04:05.000Z' },
    })

    expect(out.publishedAt).toBeUndefined()
    expect(out.title).toBe('Правленый заголовок')
  })

  it('при правке документа без даты — проставляет её', () => {
    const out = run({ operation: 'update', data: { title: 'Правка' } })

    expect(out.publishedAt).toBeInstanceOf(Date)
  })

  it('при правке заданная дата важнее проставленной', () => {
    const out = run({
      operation: 'update',
      data: { publishedAt: '2026-03-04T05:06:07.000Z' },
      originalDoc: { publishedAt: '2026-01-02T03:04:05.000Z' },
    })

    expect(out.publishedAt).toBe('2026-03-04T05:06:07.000Z')
  })
})
