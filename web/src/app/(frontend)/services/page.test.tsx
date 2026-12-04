import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'

// Адрес карточки каталога услуг — ИЗВНЕ (по сети, из другого сервиса), и он
// уходит в `href`. Значит, проверяется общим правилом портала
// (`lib/redirectTarget.ts::safeHref`) — тем же, что ссылка в тексте новости,
// ссылка на оригинал и пункт меню (промт КАРМАНА #1115).
//
// Раньше проверки здесь не было: адрес уходил в `href` как есть. Каталог
// правит оператор — то есть это ввод редактора, ровно как пункт меню:
// 'javascript:…' исполнился бы по клику на НАШЕМ домене, а '//чужой.дом'
// увёл бы человека с сайта (промт КАРМАНА #1160).

const { esaServices } = vi.hoisted(() => ({ esaServices: vi.fn() }))

vi.mock('../../../lib/auth/esaInternal', () => ({ esaServices }))

import ServicesPage from './page'

const service = (over: { url?: string; title?: string } = {}) => ({
  title: over.title ?? 'Радар',
  emoji: '📡',
  url: over.url ?? 'https://радар.вмалмыже.рф',
  desc: 'Лента событий района.',
})

const render = async (): Promise<string> => renderToStaticMarkup(await ServicesPage())

describe('каталог услуг: адрес карточки', () => {
  beforeEach(() => {
    esaServices.mockReset()
  })

  it('обычный адрес остаётся ссылкой', async () => {
    esaServices.mockResolvedValue({ ok: true, value: [service()] })
    const html = await render()
    expect(html).toContain('href="https://радар.вмалмыже.рф"')
  })

  it('javascript: не попадает в href — исполнения кода на нашем домене нет', async () => {
    esaServices.mockResolvedValue({
      ok: true,
      value: [service({ url: 'javascript:alert(1)' })],
    })
    const html = await render()
    expect(html).not.toContain('javascript:')
  })

  it('протокол-относительный адрес — не ссылка (уход с сайта)', async () => {
    esaServices.mockResolvedValue({ ok: true, value: [service({ url: '//evil.example' })] })
    const html = await render()
    expect(html).not.toContain('evil.example')
  })

  it('сервис с непригодным адресом не исчезает из каталога — но ссылкой не ведёт', async () => {
    // Функциональность не убывает: карточка показывает, какие сервисы есть
    // (название и описание), — просто адрес непригоден, и в журнал идёт строка.
    esaServices.mockResolvedValue({
      ok: true,
      value: [service({ url: 'javascript:alert(1)', title: 'ПОЗВОНИ' })],
    })
    const html = await render()
    expect(html).toContain('ПОЗВОНИ')
    expect(html).not.toContain('href=')
  })
})
