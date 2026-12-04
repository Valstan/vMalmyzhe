import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

// Картинка в тексте СТАТИЧЕСКОЙ страницы — не должна пропадать молча.
//
// Причина (промт КАРМАНА #1240). Страница читалась с `depth: 0`, а картинка в
// тексте — это узел `upload` лексикала, значение которого Payload НАПОЛНЯЕТ
// документом медиа только при глубине ≥ 1 (см. правило заполнения узлов
// lexical: `shouldPopulate = depth && currentDepth <= depth`).
//
// При `depth: 0` значение узла остаётся сырым id, `RichText` не находит для
// него адреса (карта медиа у страницы пустая — у страницы нет ни обложки, ни
// галереи) и рисует на месте картинки НИЧЕГО. То есть редактор вставляет
// картинку в «О проекте» / «Разместить рекламу», страница её сохраняет — а на
// сайте картинки нет: ни ошибки, ни строки в журнале.
//
// Ровно тот класс, что проект закрывал для картинок в тексте новости
// (промты КАРМАНА #526, #875, #895): файл есть, ссылка на него есть, а на
// странице — пусто.
//
// Проверка поведенческая: мок Payload повторяет его правило — узел `upload`
// наполняется документом медиа ТОЛЬКО при глубине ≥ 1. Поэтому тест падает на
// прежнем коде (страница читалась с `depth: 0`) и проходит после правки.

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

import { PageView } from './PageView'

const MEDIA_URL = '/media/kartinka-stranicy.png'

/**
 * Страница с картинкой в тексте.
 *
 * `populated` — так ли выглядит ответ Payload: наполненный узел `upload`
 * (документ медиа) при глубине ≥ 1 и сырой id при глубине 0.
 */
const pageWithInlineImage = (populated: boolean) => ({
  title: 'О проекте',
  content: {
    root: {
      type: 'root',
      children: [
        { type: 'paragraph', children: [{ type: 'text', text: 'Текст страницы' }] },
        {
          type: 'upload',
          version: 3,
          format: '',
          id: 'lexical-node-1',
          fields: {},
          relationTo: 'media',
          value: populated
            ? { id: 7, url: MEDIA_URL, filename: 'kartinka-stranicy.png' }
            : 7,
        },
      ],
    },
  },
})

const render = async (): Promise<string> =>
  renderToStaticMarkup(await PageView({ slug: 'o-proekte' }))

describe('картинка в тексте статической страницы', () => {
  beforeEach(() => {
    find.mockReset()
    // Правило Payload: узел upload наполняется документом медиа только при
    // глубине ≥ 1. Мок повторяет его — иначе проверка была бы проверкой мока.
    find.mockImplementation(async ({ depth }: { depth?: number }) => ({
      docs: [pageWithInlineImage((depth ?? 0) >= 1)],
    }))
  })

  it('картинка в тексте страницы видна на странице', async () => {
    const html = await render()
    expect(html).toContain(MEDIA_URL)
  })

  it('страница читается с глубиной, при которой картинки в тексте наполняются', async () => {
    await render()
    const depth = find.mock.calls[0]?.[0]?.depth
    expect(depth).toBeGreaterThanOrEqual(1)
  })

  it('текст страницы остаётся текстом (регрессия на сам рендер)', async () => {
    const html = await render()
    expect(html).toContain('Текст страницы')
    expect(html).toContain('О проекте')
  })
})
