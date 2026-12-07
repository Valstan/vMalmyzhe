import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  esaInternalUrl,
  esaLogin,
  esaMe,
  esaPublicUrl,
  esaRegister,
  esaServices,
  esaSessionCookieName,
} from './esaInternal'

// Модуль читает process.env в момент вызова (прод — runtime standalone), поэтому
// окружение готовим на каждый тест, а не на импорт.

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const okUser = {
  sub: 'u-1',
  login: 'ivan',
  email: 'ivan@example.ru',
  email_verified: true,
  display_name: 'Иван',
  role: 'radar',
}

describe('конфигурация внутреннего API', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('без ESA_INTERNAL_URL внутренний API недоступен (дефолтов-адресов нет)', async () => {
    vi.stubEnv('ESA_INTERNAL_URL', '')
    vi.stubEnv('ESA_INTERNAL_TOKEN', 'tok')
    expect(esaInternalUrl()).toBeNull()
    const res = await esaLogin('ivan', 'password123')
    expect(res).toEqual({ ok: false, status: 0, code: 'unavailable' })
  })

  it('оба адреса ЕСА читаются ОДНИМ правилом', () => {
    // Причина (промт КАРМАНА #1338). Правило «адрес сервиса из окружения»
    // было написано ДВАЖДЫ, символ в символ одно и то же: `esaInternalUrl`
    // (внутренний API) и `esaPublicUrl` (публичный адрес для ВК-входа).
    // Копия копии: правка в одной не доезжала до другой.
    for (const value of ['', '   ', 'http://127.0.0.1:8010', 'http://127.0.0.1:8010/']) {
      vi.stubEnv('ESA_INTERNAL_URL', value)
      vi.stubEnv('ESA_PUBLIC_URL', value)
      expect(esaInternalUrl(), value).toBe(esaPublicUrl())
    }
  })

  it('адрес ЕСА из окружения читается ОДНИМ правилом — а не копией', () => {
    // Сканер копий (промт КАРМАНА #1338). Признак копии — прямое чтение
    // адреса ЕСА из окружения через `envValueOr`: это и есть правило
    // «адрес сервиса из окружения», написанное своими словами (плюс срез
    // хвостового слэша). Каноническое место — `lib/auth/esaInternal.ts`.
    //
    // Комментарии не в счёт: упоминание адреса в комментарии копией правила
    // не является.
    const srcDir = fileURLToPath(new URL('../..', import.meta.url))
    const walk = (dir: string): string[] => {
      const found: string[] = []
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue
        const full = `${dir}${entry.name}`
        if (entry.isDirectory()) found.push(...walk(`${full}/`))
        else if (/\.(ts|tsx|mjs)$/.test(entry.name)) found.push(full)
      }
      return found
    }
    const offenders: string[] = []
    for (const file of walk(srcDir)) {
      const rel = file.slice(srcDir.length)
      if (rel === 'lib/auth/esaInternal.ts') continue
      if (/\.test\.(ts|tsx)$/.test(file)) continue
      const code = readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => {
          const trimmed = line.trim()
          return !trimmed.startsWith('//') && !trimmed.startsWith('*') && !trimmed.startsWith('/*')
        })
        .join('\n')
      if (/envValueOr\(\s*process\.env\.ESA_[A-Z_]*URL/.test(code)) offenders.push(rel)
    }
    expect(offenders).toEqual([])
  })

  it('имя cookie сессии ЕСА задаётся env, по умолчанию — setka_session', () => {
    vi.stubEnv('ESA_SESSION_COOKIE', '')
    vi.stubEnv('ESA_SESSION_COOKIE_NAME', '')
    expect(esaSessionCookieName()).toBe('setka_session')
    vi.stubEnv('ESA_SESSION_COOKIE_NAME', 'other')
    expect(esaSessionCookieName()).toBe('other')
  })

  it('имя cookie: каноническая ESA_SESSION_COOKIE важнее старой ESA_SESSION_COOKIE_NAME', () => {
    // Сервис ЕСА читает ESA_SESSION_COOKIE, портал раньше — только
    // ESA_SESSION_COOKIE_NAME: переименование на одной стороне тихо ломало
    // вход на другой. Теперь приоритет у канонического имени.
    vi.stubEnv('ESA_SESSION_COOKIE', 'esa_zone')
    vi.stubEnv('ESA_SESSION_COOKIE_NAME', 'legacy_name')
    expect(esaSessionCookieName()).toBe('esa_zone')
  })

  it('имя cookie: старая ESA_SESSION_COOKIE_NAME осталась запасной', () => {
    vi.stubEnv('ESA_SESSION_COOKIE', '')
    vi.stubEnv('ESA_SESSION_COOKIE_NAME', 'legacy_name')
    expect(esaSessionCookieName()).toBe('legacy_name')
  })

  it('имя cookie: пробельная каноническая переменная — как «не задана»', () => {
    // Причина (промт КАРМАНА #1031). Правило «как зовётся сессионная кука»
    // живёт на ДВУХ сторонах границы: сервис ЕСА (esa/app/config.py::_env)
    // берёт ПЕРВУЮ непустую (не пробельную) переменную из списка, иначе
    // дефолт; портал брал первую НЕПУСТУЮ строку и обрезал её — а пробельное
    // значение считал «заданным» и уходил в дефолт, минуя запасное имя.
    //
    // Что это значило на живом входе: сервис ставил cookie «legacy_name», а
    // портал искал cookie «setka_session» (cookie ставится по имени из ответа
    // ЕСА, а читается по правилу портала) — то есть человек входил и тут же
    // терял сессию, молча, без ошибки. Теперь обе стороны решают одинаково.
    vi.stubEnv('ESA_SESSION_COOKIE', '   ')
    vi.stubEnv('ESA_SESSION_COOKIE_NAME', 'legacy_name')
    expect(esaSessionCookieName()).toBe('legacy_name')
  })
})

// Правило «адрес ЕСА из окружения — это адрес» — ОДНО место на портал
// (промт КАРМАНА #1466).
//
// Причина. Правило «как взять адрес сервиса ЕСА из окружения» было написано
// в `lib/auth/esaInternal.ts::esaAddressFromEnv` — и оно проверяло только одно:
// «задано ли значение». Насколько это значение ПОХОЖЕ на адрес, не проверялся
// никто. При этом адрес из окружения уходит на публичную страницу входа
// (`app/(frontend)/login/page.tsx`) и там собирается в `href` без проверки
// (`lib/redirectTarget.ts::safeHref`, промт КАРМАНА #1115).
//
// Что из этого было. Опечатка в prod-env («вход.вмалмыже.рф» без схемы,
// «javascript:…», «//чужой.дом») доезжала до `href` на странице входа как
// есть. «//чужой.дом» — ссылка ведёт человека с нашего домена на чужой (React
// такие URL пропускает), а «javascript:…» React 19 подменяет заглушкой — но
// полагаться на защиту React в правиле нельзя: правило «адрес из окружения —
// это адрес» нарушено в любом случае, и в журнале не было ни строки.
//
// Канон проекта: «адрес из окружения — это адрес» (`lib/address.mjs::normalizeUrl`,
// промт КАРМАНА #1218) — http(s), без query и fragment, иначе «не адрес».
// Тот же адрес у issuer'а ЕСА (`lib/securityHeaders.mjs::esaIssuerUrl`) и у
// сайта (`lib/site.ts::configuredServerUrlValue`) проверяется этим правилом.
describe('адрес ЕСА из окружения — это адрес (промт КАРМАНА #1466)', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('непригодный адрес — адреса нет, а не «как есть»', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    for (const bad of [
      'javascript:alert(1)',
      '//evil.example',
      'вход.вмалмыже.рф',
      'https://хост/путь?q=1',
      'data:text/html,<script>',
    ]) {
      vi.stubEnv('ESA_PUBLIC_URL', bad)
      expect(esaPublicUrl(), bad).toBeNull()
    }
  })

  it('пригодный адрес — адрес (хвостовой слэш снят)', () => {
    vi.stubEnv('ESA_PUBLIC_URL', 'https://xn--b1ae3a1a.xn--80adkdyec4j.xn--p1ai/')
    expect(esaPublicUrl()).toBe('https://xn--b1ae3a1a.xn--80adkdyec4j.xn--p1ai')
  })

  it('отказ называет свой факт — в журнале есть строка', () => {
    vi.stubEnv('ESA_INTERNAL_URL', 'не-адрес')
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})

    expect(esaInternalUrl()).toBeNull()

    const logged = spy.mock.calls.map((call) => String(call[0])).join(' ')
    expect(logged).toContain('ESA_INTERNAL_URL')
  })

  it('внутренний адрес — тоже адрес, а не любая строка', () => {
    vi.stubEnv('ESA_INTERNAL_URL', 'javascript:alert(1)')
    expect(esaInternalUrl()).toBeNull()
  })

  it('сканер копий: адрес ЕСА из окружения проверяется ПРАВИЛОМ, а не копией', () => {
    // Признак копии — место, где адрес ЕСА читается из окружения БЕЗ проверки
    // «это вообще адрес?» (`lib/address.mjs::normalizeUrl`). Каноническое место —
    // `lib/auth/esaInternal.ts`; правило одно на портал.
    //
    // Комментарии не в счёт: упоминание адреса в комментарии копией правила
    // не является.
    const srcDir = fileURLToPath(new URL('../..', import.meta.url))
    const walk = (dir: string): string[] => {
      const found: string[] = []
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue
        const full = `${dir}${entry.name}`
        if (entry.isDirectory()) found.push(...walk(`${full}/`))
        else if (/\.(ts|tsx|mjs)$/.test(entry.name)) found.push(full)
      }
      return found
    }
    const codeOf = (file: string): string =>
      readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => {
          const trimmed = line.trim()
          return !trimmed.startsWith('//') && !trimmed.startsWith('*') && !trimmed.startsWith('/*')
        })
        .join('\n')

    const offenders: string[] = []
    for (const file of walk(srcDir)) {
      const rel = file.slice(srcDir.length)
      if (/\.test\.(ts|tsx)$/.test(file)) continue
      const code = codeOf(file)
      if (!/process\.env\.ESA_(PUBLIC|INTERNAL)_URL/.test(code)) continue
      if (!code.includes('normalizeUrl')) offenders.push(rel)
    }
    expect(offenders).toEqual([])
  })

  it('сканер копий: адрес ЕСА, уходящий в href, проверяется safeHref', () => {
    // Признак копии — страница, которая берёт адрес ЕСА для ссылки и уходит в
    // `href` без общего правила (`lib/redirectTarget.ts::safeHref`, промт
    // КАРМАНА #1115). Раньше так было на странице входа: адрес из окружения
    // подставлялся в `href` как есть.
    const srcDir = fileURLToPath(new URL('../..', import.meta.url))
    const walk = (dir: string): string[] => {
      const found: string[] = []
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name.startsWith('.')) continue
        const full = `${dir}${entry.name}`
        if (entry.isDirectory()) found.push(...walk(`${full}/`))
        else if (/\.(ts|tsx|mjs)$/.test(entry.name)) found.push(full)
      }
      return found
    }
    const codeOf = (file: string): string =>
      readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => {
          const trimmed = line.trim()
          return !trimmed.startsWith('//') && !trimmed.startsWith('*') && !trimmed.startsWith('/*')
        })
        .join('\n')

    const offenders: string[] = []
    for (const file of walk(srcDir)) {
      const rel = file.slice(srcDir.length)
      if (/\.test\.(ts|tsx)$/.test(file)) continue
      const code = codeOf(file)
      if (!code.includes('esaPublicUrl')) continue
      if (!code.includes('href=')) continue
      if (!code.includes('safeHref')) offenders.push(rel)
    }
    expect(offenders).toEqual([])
  })
})

describe('вход и регистрация', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('логин ходит на /internal/auth/login с общим токеном и разбором тела', async () => {
    vi.stubEnv('ESA_INTERNAL_URL', 'http://127.0.0.1:8010')
    vi.stubEnv('ESA_INTERNAL_TOKEN', 'shared')
    const fetchMock = vi.fn().mockResolvedValue(
      json({ ok: true, user: okUser, session: { name: 'setka_session', value: 'v', domain: null, path: '/', secure: true, max_age: 10 } }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const res = await esaLogin('ivan', 'password123')
    expect(res.ok).toBe(true)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('http://127.0.0.1:8010/internal/auth/login')
    expect((init.headers as Record<string, string>)['X-ESA-Internal-Token']).toBe('shared')
    expect(JSON.parse(init.body as string)).toEqual({ login: 'ivan', password: 'password123' })
  })

  it('отказ сервиса приходит кодом, а не исключением', async () => {
    vi.stubEnv('ESA_INTERNAL_URL', 'http://127.0.0.1:8010')
    vi.stubEnv('ESA_INTERNAL_TOKEN', 'shared')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ detail: 'Неверный логин или пароль' }, 401)))

    const res = await esaLogin('ivan', 'nope')
    expect(res).toEqual({ ok: false, status: 401, code: 'invalid_credentials' })
  })

  it('статус отказа разбирается в код: 409 — логин занят, 403 — инвайт', async () => {
    vi.stubEnv('ESA_INTERNAL_URL', 'http://127.0.0.1:8010')
    vi.stubEnv('ESA_INTERNAL_TOKEN', 'shared')
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    fetchMock.mockResolvedValueOnce(json({ detail: 'занят' }, 409))
    expect(await esaRegister({ login: 'ivan', password: 'password123' })).toEqual({
      ok: false,
      status: 409,
      code: 'login_taken',
    })

    fetchMock.mockResolvedValueOnce(json({ detail: 'нужен инвайт-код' }, 403))
    expect(await esaRegister({ login: 'ivan', password: 'password123' })).toEqual({
      ok: false,
      status: 403,
      code: 'invalid_invite',
    })
  })

  it('машинный код причины из тела отказа важнее кода по статусу', async () => {
    // Граница портал ↔ ЕСА: сервис отдаёт код ПРИЧИНЫ, а по одному статусу
    // 409 («занято») человек не отличил бы «занят логин» от «занят адрес».
    // Промт КАРМАНА #446: занятый адрес — отдельная причина (email_taken).
    vi.stubEnv('ESA_INTERNAL_URL', 'http://127.0.0.1:8010')
    vi.stubEnv('ESA_INTERNAL_TOKEN', 'shared')
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    fetchMock.mockResolvedValueOnce(
      json({ detail: 'Электронная почта уже занята', code: 'email_taken' }, 409),
    )
    expect(await esaRegister({ login: 'ivan', password: 'password123' })).toEqual({
      ok: false,
      status: 409,
      code: 'email_taken',
    })
  })

  it('отказ по проверке данных — это «плохие данные», а не «сервис недоступен»', async () => {
    // Причина (промт КАРМАНА #544). Статуса 422 в карте кодов не было, и отказ
    // по проверке тела попадал в запасной код 'unavailable' — портал показывал
    // «Единая система авторизации сейчас недоступна», хотя сервис жив и жив
    // именно потому, что отказал по существу. То есть человеку говорили неправду.
    vi.stubEnv('ESA_INTERNAL_URL', 'http://127.0.0.1:8010')
    vi.stubEnv('ESA_INTERNAL_TOKEN', 'shared')
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    fetchMock.mockResolvedValueOnce(json({ detail: [{ loc: ['body', 'login'], msg: 'too short' }] }, 422))
    expect(await esaLogin('iv', 'password123')).toEqual({
      ok: false,
      status: 422,
      code: 'invalid_request',
    })
  })

  it('сетевой сбой — это unavailable, а не падение', async () => {
    vi.stubEnv('ESA_INTERNAL_URL', 'http://127.0.0.1:8010')
    vi.stubEnv('ESA_INTERNAL_TOKEN', 'shared')
    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new Error('ECONNREFUSED')),
    )

    const res = await esaLogin('ivan', 'password123')
    expect(res).toEqual({ ok: false, status: 0, code: 'unavailable' })
  })

  it('сетевой сбой попадает в журнал — ошибка не глотается молча', async () => {
    // Раньше `catch { return null }` оставлял «вход недоступен» без единой
    // строчки в журнале: ломаться могло что угодно (сервис не поднялся, сеть,
    // таймаут), а следов не оставалось.
    vi.stubEnv('ESA_INTERNAL_URL', 'http://127.0.0.1:8010')
    vi.stubEnv('ESA_INTERNAL_TOKEN', 'shared')
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('ECONNREFUSED')))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})

    await esaLogin('ivan', 'password123')

    expect(spy).toHaveBeenCalled()
    const logged = spy.mock.calls.map((call) => String(call[0])).join(' ')
    expect(logged).toContain('/internal/auth/login')
    expect(logged).toContain('ECONNREFUSED')
    // Секреты в журнал не попадают.
    expect(logged).not.toContain('shared')
  })

  it('регистрация передаёт инвайт-код, только если он введён', async () => {
    vi.stubEnv('ESA_INTERNAL_URL', 'http://127.0.0.1:8010')
    vi.stubEnv('ESA_INTERNAL_TOKEN', 'shared')
    const fetchMock = vi.fn().mockResolvedValue(
      json({ ok: true, user: okUser, session: { name: 'setka_session', value: 'v', domain: null, path: '/', secure: true, max_age: 10 } }),
    )
    vi.stubGlobal('fetch', fetchMock)

    await esaRegister({ login: 'ivan', password: 'password123' })
    expect(JSON.parse((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string)).toEqual({
      login: 'ivan',
      password: 'password123',
    })

    await esaRegister({ login: 'ivan', password: 'password123', invite_code: 'code-1' })
    expect(
      JSON.parse((fetchMock.mock.calls[1] as [string, RequestInit])[1].body as string),
    ).toEqual({ login: 'ivan', password: 'password123', invite_code: 'code-1' })
  })
})

describe('кто вошёл и каталог', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('me передаёт значение зонной cookie и возвращает профиль', async () => {
    vi.stubEnv('ESA_INTERNAL_URL', 'http://127.0.0.1:8010')
    vi.stubEnv('ESA_INTERNAL_TOKEN', 'shared')
    const fetchMock = vi.fn().mockResolvedValue(json({ user: okUser }))
    vi.stubGlobal('fetch', fetchMock)

    const res = await esaMe('session-token')
    expect(res.ok).toBe(true)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('http://127.0.0.1:8010/internal/auth/me')
    expect((init.headers as Record<string, string>)['X-ESA-Session']).toBe('session-token')
  })

  it('каталог сервисов приходит списком', async () => {
    vi.stubEnv('ESA_INTERNAL_URL', 'http://127.0.0.1:8010')
    vi.stubEnv('ESA_INTERNAL_TOKEN', 'shared')
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(json({ services: [{ title: 'вМалмыже.РФ', emoji: '🏛', url: 'https://x', desc: 'd' }] })),
    )

    const res = await esaServices()
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.value).toHaveLength(1)
  })
})
