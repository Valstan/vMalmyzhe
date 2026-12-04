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

// Правда о своём состоянии (промт КАРМАНА #1260).
//
// Причина. Каталог услуг отдавал ОДИН текст на два разных состояния:
// «Каталог сервисов сейчас недоступен» показывался и когда внутренний API ЕСА
// недоступен, и когда он ответил, но список пуст. То есть страница говорила
// неправду о собственном содержимом — и в журнале не было ни строки (строка
// печаталась только при отказе по существу).
//
// Ровно тот класс, что проект закрывал для других страниц: «не знаем» и «нет» —
// разные вещи (лента — промт #789, баннеры — #963, поиск — #1198, машинные
// каналы — #895). Здесь правило не доехало до одного места — и страница
// солгала.
describe('каталог услуг: правда о своём состоянии', () => {
  beforeEach(() => {
    esaServices.mockReset()
  })

  it('внутренний API недоступен — страница говорит «недоступен»', async () => {
    esaServices.mockResolvedValue({ ok: false, status: 500, code: 'unavailable' })
    const html = await render()
    expect(html).toContain('недоступен')
    expect(html).not.toContain('пуст')
  })

  it('каталог доступен, но пуст — страница НЕ говорит «недоступен»', async () => {
    // Каталог ответил и вернул пустой список: он ДОСТУПЕН, просто пуст.
    // Прежде здесь читалось «Каталог сервисов сейчас недоступен» — то есть
    // страница врала о своём содержимом.
    esaServices.mockResolvedValue({ ok: true, value: [] })
    const html = await render()
    expect(html).toContain('пуст')
    expect(html).not.toContain('недоступен')
  })

  it('пустой каталог — не молча: в журнал идёт строка', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      esaServices.mockResolvedValue({ ok: true, value: [] })
      await render()
      expect(warn).toHaveBeenCalled()
      expect(error).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
      error.mockRestore()
    }
  })
})
