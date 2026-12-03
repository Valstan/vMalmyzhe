import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { POST } from './route'

// POST /api/auth/password — вход по паролю и регистрация.
//
// Тесты закрывают два дефекта, найденных при обслуживании контура входа:
//   1) open-redirect: `next` вида '/\evil.example' уводил человека на чужой
//      дом (браузер читает обратный слэш как разделитель, как прямой);
//   2) падение на отказе: без NEXT_PUBLIC_SERVER_URL фолбэк базы редиректа
//      был строкой '/' — `new URL(path, '/')` бросает, и отказ отдавал 500.

const ESA_USER = {
  sub: '11111111-1111-1111-1111-111111111111',
  login: 'ivan',
  email: 'ivan@example.com',
  email_verified: true,
  display_name: 'Иван',
  role: 'radar',
}

const ESA_SESSION = {
  name: 'setka_session',
  value: 'esa-token',
  domain: '.example.com',
  path: '/',
  secure: true,
  max_age: 3600,
}

const post = (fields: Record<string, string>, origin = 'https://portal.example'): NextRequest => {
  const form = new FormData()
  for (const [key, value] of Object.entries(fields)) form.set(key, value)
  return new NextRequest(`${origin}/api/auth/password`, { method: 'POST', body: form })
}

describe('POST /api/auth/password', () => {
  beforeEach(() => {
    vi.stubEnv('ESA_INTERNAL_URL', 'http://127.0.0.1:9')
    vi.stubEnv('ESA_INTERNAL_TOKEN', 'internal-token')
    vi.stubEnv('PAYLOAD_SECRET', 'payload-secret')
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ ok: true, user: ESA_USER, session: ESA_SESSION }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
      ),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('обычный вход возвращает на запрошенный путь', async () => {
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'https://portal.example')
    const res = await POST(post({ login: 'ivan', password: 'long-password', next: '/news' }))

    expect(res.status).toBe(303)
    expect(res.headers.get('location')).toBe('https://portal.example/news')
  })

  it('next с обратным слэшем не уводит на чужой дом', async () => {
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'https://portal.example')
    const res = await POST(
      post({ login: 'ivan', password: 'long-password', next: '/\\evil.example' }),
    )

    expect(res.status).toBe(303)
    const location = res.headers.get('location') ?? ''
    expect(location.startsWith('https://portal.example/')).toBe(true)
    expect(new URL(location).host).toBe('portal.example')
  })

  it('без NEXT_PUBLIC_SERVER_URL отказ — редирект на страницу входа, а не 500', async () => {
    // Причина (промт КАРМАНА #544): отказ теперь определяет СЕРВИС (правило
    // «логин/пароль» — одно место, у него), а не копия правила в портале.
    // Проверка формы отказа та же: редирект на страницу входа, а не 500.
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', undefined)
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ code: 'invalid_credentials' }), {
            status: 401,
            headers: { 'content-type': 'application/json' },
          }),
      ),
    )
    const res = await POST(post({ login: 'ivan', password: 'long-password' }))

    expect(res.status).toBe(303)
    expect(res.headers.get('location')).toBe(
      'https://portal.example/login?error=invalid_credentials',
    )
  })

  it('вход с паролем короче 8 знаков уходит к сервису, а не отказом портала', async () => {
    // Причина (промт КАРМАНА #544). Копия правила «логин/пароль» в портале
    // была строже сервиса и одинаковой для обоих режимов: пароль короче
    // 8 знаков (перенесённые со Сарафана аккаунты) сервис принимает, а портал
    // отказывал человеку во входе — и показывал текст от ПРАВИЛА РЕГИСТРАЦИИ
    // («пароль — от 8 знаков»), то есть говорил неправду.
    // Теперь правило одно — у сервиса; портал передаёт данные и показывает
    // его отказ.
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'https://portal.example')
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({ ok: true, user: ESA_USER, session: ESA_SESSION }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const res = await POST(post({ login: 'ivan', password: 'short', next: '/news' }))

    expect(res.status).toBe(303)
    expect(res.headers.get('location')).toBe('https://portal.example/news')
    expect(fetchMock).toHaveBeenCalled()
  })

  it('отказ сервиса по регистрации показан с его кодом и режимом', async () => {
    // Плохие данные решает сервис: его отказ доезжает до человека как есть —
    // вместе с кодом причины и режимом формы.
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'https://portal.example')
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ detail: 'Некорректные данные запроса' }), {
            status: 400,
            headers: { 'content-type': 'application/json' },
          }),
      ),
    )

    const res = await POST(post({ mode: 'register', login: 'ivan', password: 'short' }))

    expect(res.status).toBe(303)
    const location = new URL(res.headers.get('location') ?? '')
    expect(location.pathname).toBe('/login')
    expect(location.searchParams.get('error')).toBe('invalid_request')
    expect(location.searchParams.get('mode')).toBe('register')
  })

  it('тело не form — отказ по существу (редирект на страницу входа), а не 500', async () => {
    // Причина (промт КАРМАНА #1096). `await req.formData()` бросает на теле,
    // которое не form (например, JSON от робота или кривого клиента), и
    // исключение уходило наружу: публичный вход отвечал 500. Тот же класс,
    // что закрыт в соседнем маршруте (api/auth/vk-return): отказ должен
    // называть свой факт и вести человека на страницу входа, а не ронять
    // сервис.
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'https://portal.example')
    const req = new NextRequest('https://portal.example/api/auth/password', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ login: 'ivan', password: 'long-password' }),
    })

    const res = await POST(req)

    expect(res.status).toBe(303)
    const location = new URL(res.headers.get('location') ?? '')
    expect(location.pathname).toBe('/login')
    expect(location.searchParams.get('error')).toBe('invalid_request')
  })

  it('без NEXT_PUBLIC_SERVER_URL успешный вход — редирект на origin запроса', async () => {
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', undefined)
    const res = await POST(post({ login: 'ivan', password: 'long-password', next: '/news' }))

    expect(res.status).toBe(303)
    expect(res.headers.get('location')).toBe('https://portal.example/news')
  })

  it('при отказе адрес возврата сохраняется', async () => {
    // Причина (промт КАРМАНА #446): отказ уводил на /login БЕЗ next — то есть
    // человек, пришедший входами на конкретную страницу, после неверного
    // пароля терял цель входа (его выбрасывало на главную).
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'https://portal.example')
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ code: 'invalid_credentials' }), {
            status: 401,
            headers: { 'content-type': 'application/json' },
          }),
      ),
    )

    const res = await POST(
      post({ login: 'ivan', password: 'long-password', next: '/news/page/2' }),
    )

    expect(res.status).toBe(303)
    const location = new URL(res.headers.get('location') ?? '')
    expect(location.pathname).toBe('/login')
    expect(location.searchParams.get('error')).toBe('invalid_credentials')
    expect(location.searchParams.get('next')).toBe('/news/page/2')
  })

  it('при отказе next остаётся санированным (чужая цель не подставляется)', async () => {
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'https://portal.example')
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ code: 'invalid_credentials' }), {
            status: 401,
            headers: { 'content-type': 'application/json' },
          }),
      ),
    )

    const res = await POST(
      post({ login: 'ivan', password: 'long-password', next: '/\\evil.example' }),
    )

    expect(res.status).toBe(303)
    const location = new URL(res.headers.get('location') ?? '')
    expect(location.host).toBe('portal.example')
    // Гард отбросил цель — значит, и в адрес возврата она не попала.
    expect(location.searchParams.get('next')).toBeNull()
  })
})
