import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { buildRedirectUri, getEsaConfig, normalizeUrl } from './esa'

// Строка, зарегистрированная у Сарафана и отправленная ему письмом
// (mailbox/to-brain/2026-09-02-esa-redirect-uri-exact-string.md). Меняется
// только вместе с перерегистрацией клиента.
const EXACT = 'https://xn--80adkdyec4j.xn--p1ai/api/auth/callback'

describe('buildRedirectUri — байт в байт', () => {
  it('кириллический SERVER_URL даёт punycode-строку (G133)', () => {
    expect(buildRedirectUri('https://вмалмыже.рф')).toBe(EXACT)
  })

  it('punycode SERVER_URL даёт ту же строку', () => {
    expect(buildRedirectUri('https://xn--80adkdyec4j.xn--p1ai')).toBe(EXACT)
  })

  it('хвостовой слэш и регистр хоста не меняют результат', () => {
    expect(buildRedirectUri('https://вмалмыже.рф/')).toBe(EXACT)
    expect(buildRedirectUri('HTTPS://XN--80ADKDYEC4J.XN--P1AI')).toBe(EXACT)
  })

  it('локальный dev-URL с портом сохраняет порт', () => {
    expect(buildRedirectUri('http://localhost:3004')).toBe(
      'http://localhost:3004/api/auth/callback',
    )
  })

  it('пусто и мусор → null', () => {
    expect(buildRedirectUri('')).toBeNull()
    expect(buildRedirectUri('not a url')).toBeNull()
  })
})

describe('normalizeUrl', () => {
  it('корень без хвостового слэша, путь как есть', () => {
    expect(normalizeUrl('https://вход.вмалмыже.рф/')).toBe(
      'https://xn--b1ae3a1a.xn--80adkdyec4j.xn--p1ai',
    )
    expect(normalizeUrl('https://h.example/a/b/')).toBe('https://h.example/a/b/')
  })

  it('query и fragment в redirect_uri недопустимы', () => {
    expect(normalizeUrl('https://h.example/cb?x=1')).toBeNull()
    expect(normalizeUrl('https://h.example/cb#f')).toBeNull()
  })

  it('схема не http(s) — это не адрес', () => {
    // Причина (промт КАРМАНА #1218). Разбор URL принимает ЛЮБУЮ схему, а
    // `origin` у не-http-схем — строка «null». То есть прежде
    // `normalizeUrl('javascript:alert(1)')` давал «nullalert(1)» — не адрес,
    // но строка, которая выглядит как адрес и потому проходила дальше как
    // «настроенный issuer». А на таком значении сборка падала:
    // `new URL(issuer).origin` в `esaOriginForCsp` бросал.
    expect(normalizeUrl('javascript:alert(1)')).toBeNull()
    expect(normalizeUrl('data:text/html,<script>')).toBeNull()
    expect(normalizeUrl('mailto:a@example.com')).toBeNull()
  })
})

describe('getEsaConfig', () => {
  const saved = { ...process.env }
  afterEach(() => {
    process.env = { ...saved }
  })

  it('без секрета — null (портал живёт без входа)', () => {
    delete process.env.ESA_CLIENT_SECRET_PORTAL
    expect(getEsaConfig()).toBeNull()
  })

  it('пробельный секрет — тоже «не задан» (канон проекта)', () => {
    // Переменная объявлена, а значения нет (обычное дело в prod-env). Раньше
    // такая считалась «заданной»: портал показывал кнопку входа и уходил в
    // обмен кода с заведомо неверным секретом — отказ приходил от ЕСА и
    // выглядел как «вход сломан», а не как «секрет не задан»
    // (промт КАРМАНА #1115).
    //
    // Окружение готовим ТАК, чтобы конфиг собирался: иначе отказ был бы от
    // отсутствия redirect_uri, а не от секрета — и проверка ничего бы не
    // доказывала.
    process.env.NEXT_PUBLIC_SERVER_URL = 'https://вмалмыже.рф'
    delete process.env.ESA_REDIRECT_URI

    process.env.ESA_CLIENT_SECRET_PORTAL = 'x'
    expect(getEsaConfig()).not.toBeNull()

    process.env.ESA_CLIENT_SECRET_PORTAL = '   '
    expect(getEsaConfig()).toBeNull()
  })

  it('с секретом — дефолты: issuer punycode, client_id portal, redirect из SERVER_URL', () => {
    process.env.ESA_CLIENT_SECRET_PORTAL = 'x'
    process.env.NEXT_PUBLIC_SERVER_URL = 'https://вмалмыже.рф'
    delete process.env.ESA_ISSUER_URL
    delete process.env.ESA_CLIENT_ID
    delete process.env.ESA_REDIRECT_URI
    expect(getEsaConfig()).toEqual({
      issuer: 'https://xn--b1ae3a1a.xn--80adkdyec4j.xn--p1ai',
      clientId: 'portal',
      clientSecret: 'x',
      redirectUri: EXACT,
    })
  })

  it('ESA_REDIRECT_URI переопределяет, но тоже нормализуется', () => {
    process.env.ESA_CLIENT_SECRET_PORTAL = 'x'
    process.env.ESA_REDIRECT_URI = 'https://вмалмыже.рф/auth/esa/callback'
    expect(getEsaConfig()?.redirectUri).toBe(
      'https://xn--80adkdyec4j.xn--p1ai/auth/esa/callback',
    )
  })
})

// ── Отказ «ЕСА не настроена» должен быть виден (промт КАРМАНА #1295) ───────
//
// Три из четырёх случаев, когда конфиг ЕСА не собирается, — это ОШИБКА
// НАСТРОЙКИ оператора (опечатка в prod-env), а не штатное «входа нет».
// Прежде все три проходили молча: вход выключался целиком, а в журнале не
// было ни одной строки — «вход сломался» и «опечатались в окружении»
// выглядели одинаково.
describe('getEsaConfig — отказ называет свой факт', () => {
  const saved = { ...process.env }
  let errors: string[] = []

  /**
   * Свежий экземпляр модуля: в нём пуста память «уже сообщённых» причин,
   * поэтому каждый теск считает свои строки сам (и не зависит от порядка).
   */
  const freshConfig = async () => {
    vi.resetModules()
    const mod = await import('./esa')
    return mod.getEsaConfig
  }

  beforeEach(() => {
    errors = []
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errors.push(args.map((a) => String(a)).join(' '))
    })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    process.env = { ...saved }
    vi.restoreAllMocks()
  })

  it('битый ESA_ISSUER_URL — вход выключен И в журнале есть строка', async () => {
    process.env.ESA_CLIENT_SECRET_PORTAL = 'x'
    process.env.NEXT_PUBLIC_SERVER_URL = 'https://вмалмыже.рф'
    process.env.ESA_ISSUER_URL = 'вход.вмалмыже.рф' // без схемы

    const config = await freshConfig()
    expect(config()).toBeNull()
    expect(errors.join('\n')).toContain('ESA_ISSUER_URL')
  })

  it('битый ESA_REDIRECT_URI — вход выключен И в журнале есть строка', async () => {
    process.env.ESA_CLIENT_SECRET_PORTAL = 'x'
    process.env.NEXT_PUBLIC_SERVER_URL = 'https://вмалмыже.рф'
    process.env.ESA_REDIRECT_URI = 'не адрес'

    const config = await freshConfig()
    expect(config()).toBeNull()
    expect(errors.join('\n')).toContain('ESA_REDIRECT_URI')
  })

  it('без SERVER_URL и без REDIRECT_URI — вход выключен И в журнале есть строка', async () => {
    process.env.ESA_CLIENT_SECRET_PORTAL = 'x'
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', undefined)
    delete process.env.ESA_REDIRECT_URI

    const config = await freshConfig()
    expect(config()).toBeNull()
    expect(errors.join('\n')).toContain('NEXT_PUBLIC_SERVER_URL')
  })

  it('причина называется ОДИН раз — журнал не заливается на каждый запрос', async () => {
    process.env.ESA_CLIENT_SECRET_PORTAL = 'x'
    process.env.NEXT_PUBLIC_SERVER_URL = 'https://вмалмыже.рф'
    process.env.ESA_ISSUER_URL = 'вход.вмалмыже.рф'

    const config = await freshConfig()
    config()
    config()
    config()

    expect(errors).toHaveLength(1)
  })

  it('нет секрета — тишина: это штатное «вход не настроен», а не поломка', async () => {
    delete process.env.ESA_CLIENT_SECRET_PORTAL
    process.env.NEXT_PUBLIC_SERVER_URL = 'https://вмалмыже.рф'

    const config = await freshConfig()
    expect(config()).toBeNull()
    expect(errors).toHaveLength(0)
  })
})
