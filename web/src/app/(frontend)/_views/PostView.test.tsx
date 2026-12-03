import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

// Ссылка на оригинал в карточке новости — адрес проверяется
// (промт КАРМАНА #1115).
//
// Причина. Ссылка на оригинал («Источник: …») уходит в `href` на КАЖДОЙ
// новости. Проверка стояла только на границе доставки из ВК
// (`lib/ingest.ts::isHttpUrl`) — то есть в админке адрес можно было переписать
// на 'javascript:…', и он исполнился бы на нашем домене по клику.

const { find } = vi.hoisted(() => ({ find: vi.fn() }))

vi.mock('payload', () => ({
  getPayload: vi.fn(async () => ({ find })),
}))
vi.mock('@payload-config', () => ({ default: {} }))
vi.mock('next/navigation', () => ({
  notFound: vi.fn(() => {
    throw new Error('NEXT_NOT_FOUND')
  }),
}))

import { PostView } from './PostView'

const postWith = (sourceUrl: string) => ({
  title: 'Новость',
  slug: 'novost',
  content: {
    root: {
      type: 'root',
      children: [{ type: 'paragraph', children: [{ type: 'text', text: 'Текст новости' }] }],
    },
  },
  source: { vkPostId: '-1_2', sourceUrl },
})

const render = async (): Promise<string> =>
  renderToStaticMarkup(await PostView({ slug: 'novost' }))

describe('ссылка на оригинал в новости', () => {
  beforeEach(() => {
    find.mockReset()
  })

  it('обычная ссылка на оригинал остаётся ссылкой', async () => {
    find.mockResolvedValue({ docs: [postWith('https://vk.com/wall-1_2')] })
    const html = await render()
    expect(html).toContain('href="https://vk.com/wall-1_2"')
    expect(html).toContain('Источник')
  })

  it('javascript: не попадает в href — блока «Источник» нет', async () => {
    find.mockResolvedValue({ docs: [postWith('javascript:alert(1)')] })
    const html = await render()
    expect(html).not.toContain('javascript:')
    expect(html).not.toContain('Источник')
  })

  it('протокол-относительный адрес — не ссылка (уход с сайта)', async () => {
    find.mockResolvedValue({ docs: [postWith('//evil.example')] })
    const html = await render()
    expect(html).not.toContain('evil.example')
  })
})
