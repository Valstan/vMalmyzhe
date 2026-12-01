import { describe, expect, it } from 'vitest'

import { escapeLikePattern, postsSearchWhere } from './likePattern'

// Текст, который попадает в LIKE-шаблон, — не шаблон (промт КАРМАНА #492).
//
// Payload отдаёт оператору `like` значение как есть и сам оборачивает каждое
// слово в «%…%» (в Postgres это ILIKE). Символы LIKE при этом не экранировались:
// запрос «100%» искал «100» + что угодно после него, а «дома_» — «дома» + любой
// символ. Человек получал новости, которых не спрашивал.
describe('экранирование LIKE-шаблона', () => {
  it('обычный текст не меняется', () => {
    expect(escapeLikePattern('Малмыж')).toBe('Малмыж')
    expect(escapeLikePattern('открытие площадки')).toBe('открытие площадки')
  })

  it('процент — литерал, а не «любая последовательность»', () => {
    expect(escapeLikePattern('100%')).toBe('100\\%')
    expect(escapeLikePattern('%')).toBe('\\%')
  })

  it('подчёркивание — литерал, а не «любой символ»', () => {
    expect(escapeLikePattern('дома_')).toBe('дома\\_')
  })

  it('обратный слэш экранируется первым — иначе он экранировал бы уже экранированное', () => {
    expect(escapeLikePattern('a\\b')).toBe('a\\\\b')
    expect(escapeLikePattern('\\%')).toBe('\\\\\\%')
  })

  it('всё вместе — как в запросе человека', () => {
    expect(escapeLikePattern('100%_a\\b')).toBe('100\\%\\_a\\\\b')
  })
})

// Правило, применённое к запросу: в базу уходит литерал, а не шаблон.
describe('условие поиска по новостям', () => {
  it('заголовок и рубрика ищутся по одному и тому же литералу', () => {
    const where = postsSearchWhere('100%')
    expect(where.or).toEqual([
      { title: { like: '100\\%' } },
      { category: { like: '100\\%' } },
    ])
  })

  it('обычный запрос не меняется', () => {
    const where = postsSearchWhere('Малмыж')
    expect(where.or).toEqual([
      { title: { like: 'Малмыж' } },
      { category: { like: 'Малмыж' } },
    ])
  })
})
