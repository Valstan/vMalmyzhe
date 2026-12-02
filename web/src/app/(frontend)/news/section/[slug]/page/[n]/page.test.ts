import { beforeEach, describe, expect, it, vi } from 'vitest'

// Номер страницы пагинации рубрики (промт КАРМАНА #422).
//
// Причина: тот же дефект, что и в ленте (/news/page/[n]): номер брался как
// `Number(n)` и принимал «02», «2.0», «0x10» — один и тот же контент
// рубрики отдавался по разным адресам.

const { notFound } = vi.hoisted(() => ({
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND')
  }),
}))

vi.mock('next/navigation', () => ({ notFound }))
vi.mock('../../../../../../../lib/portal', () => ({
  getSectionBySlug: vi.fn(async () => ({ id: 1, slug: 'novosti', title: 'Новости' })),
  getSectionMeta: vi.fn(async () => ({ id: 1, slug: 'novosti', title: 'Новости' })),
}))
vi.mock('../../../../../_views/NewsView', () => ({
  NewsView: () => null,
}))

import SectionPageN, { generateMetadata } from './page'

const render = async (n: string) =>
  SectionPageN({ params: Promise.resolve({ slug: 'novosti', n }) })

describe('страница пагинации рубрики', () => {
  beforeEach(() => {
    notFound.mockClear()
  })

  it('каноничный номер страницы открывается', async () => {
    await render('2')
    expect(notFound).not.toHaveBeenCalled()
  })

  it('неканоничная запись номера — 404', async () => {
    for (const raw of ['02', '2.0', '2e0', '0x10', ' 2 ']) {
      notFound.mockClear()
      await expect(render(raw)).rejects.toThrow('NEXT_NOT_FOUND')
    }
  })

  it('метаданные каноничной страницы объявляют свой адрес', async () => {
    const meta = await generateMetadata({ params: Promise.resolve({ slug: 'novosti', n: '2' }) })
    expect(meta.alternates).toEqual({ canonical: '/news/section/novosti/page/2' })
  })

  it('метаданные мусорного номера не объявляют свой адрес', async () => {
    const meta = await generateMetadata({
      params: Promise.resolve({ slug: 'novosti', n: '02' }),
    })
    expect(meta.alternates).toBeUndefined()
  })
})
