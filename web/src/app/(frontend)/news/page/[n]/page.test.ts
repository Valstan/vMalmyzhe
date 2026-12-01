import { beforeEach, describe, expect, it, vi } from 'vitest'

// Номер страницы пагинации ленты (промт КАРМАНА #422).
//
// Причина: номер брался как `Number(n)`, а `Number` принимает «02», «2.0»,
// «0x10», « 2 ». Тот же контент ленты отдавался по разным адресам —
// бесконечно много дублей, и каждый отвечал 200. Плюс `generateMetadata` не
// проверял номер: для мусорного значения страница отдавала 404, а в
// метаданных объявляла свой канонический адрес.

const { notFound } = vi.hoisted(() => ({
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND')
  }),
}))

vi.mock('next/navigation', () => ({ notFound }))
vi.mock('../../../_views/NewsView', () => ({
  NewsView: () => null,
}))

import NewsPageN, { generateMetadata } from './page'

const render = async (n: string) => NewsPageN({ params: Promise.resolve({ n }) })

describe('страница пагинации ленты', () => {
  beforeEach(() => {
    notFound.mockClear()
  })

  it('каноничный номер страницы открывается', async () => {
    await render('2')
    expect(notFound).not.toHaveBeenCalled()
  })

  it('неканоничная запись номера — 404, а не второй адрес того же контента', async () => {
    for (const raw of ['02', '2.0', '2e0', '0x10', ' 2 ', '+2']) {
      notFound.mockClear()
      await expect(render(raw)).rejects.toThrow('NEXT_NOT_FOUND')
    }
  })

  it('первая страница идёт отдельным адресом (/news) — здесь её нет', async () => {
    await expect(render('1')).rejects.toThrow('NEXT_NOT_FOUND')
  })

  it('метаданные каноничной страницы объявляют свой адрес', async () => {
    const meta = await generateMetadata({ params: Promise.resolve({ n: '2' }) })
    expect(meta.alternates).toEqual({ canonical: '/news/page/2' })
  })

  it('метаданные мусорного номера не объявляют свой адрес', async () => {
    const meta = await generateMetadata({ params: Promise.resolve({ n: '02' }) })
    expect(meta.alternates).toBeUndefined()
  })
})
