import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { POST } from './route'

// POST /api/auth/logout — выход из портала.
//
// Главное здесь — правило «сессия ПОРТАЛА гасится ВСЕГДА» (промт КАРМАНА
// #1375). Прежде перед гашением стоял гейт «настроен ли OIDC-клиент ЕСА» →
// 404: при незаданном или битом `ESA_CLIENT_SECRET_PORTAL` / `ESA_ISSUER_URL`
// выход отвечал 404, и сессия портала (срок 30 дней) оставалась жить.
//
// При этом парольный вход (`api/auth/password`) и возврат из ВК-входа
// (`api/auth/vk-return`) от OIDC-клиента ЕСА НЕ зависят: они ходят во
// ВНУТРЕННИЙ API ЕСА. То есть в этом состоянии посетитель ВХОДИЛ на портал
// (сессия выдавалась), а выйти не мог — «Выйти» отвечал 404, и в шапке не
// было даже кнопки (см. `api/auth/me`).

const DISCOVERY = {
  issuer: 'https://esa.example',
  authorization_endpoint: 'https://esa.example/oidc/authorize',
  token_endpoint: 'https://esa.example/oidc/token',
  jwks_uri: 'https://esa.example/.well-known/jwks.json',
  end_session_endpoint: 'https://esa.example/oidc/logout',
}

const post = (origin = 'https://portal.example'): NextRequest =>
  new NextRequest(`${origin}/api/auth/logout`, { method: 'POST' })

/** Set-Cookie сессии портала — ищем по имени и сроку. */
const sessionCookie = (res: Response): string => res.headers.get('set-cookie') ?? ''

describe('POST /api/auth/logout', () => {
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'https://portal.example')
    vi.stubEnv('ESA_ISSUER_URL', DISCOVERY.issuer)
    vi.stubEnv('ESA_CLIENT_SECRET_PORTAL', 'client-secret')
    vi.stubEnv('PAYLOAD_SECRET', 'payload-secret')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify(DISCOVERY), { status: 200 })),
    )
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('OIDC-клиент ЕСА не настроен — сессия портала всё равно гасится', async () => {
    // Состояние, в котором посетитель МОГ войти (парольным входом или
    // возвратом из ВК-входа — они от клиента ЕСА не зависят), а выйти не мог.
    vi.stubEnv('ESA_CLIENT_SECRET_PORTAL', undefined)
    const res = await POST(post())

    expect(res.status).toBe(303)
    const cookie = sessionCookie(res)
    expect(cookie).toContain('__Host-vm_resident=')
    expect(cookie).toContain('Max-Age=0')
  })

  it('OIDC-клиент ЕСА не настроен — выход ведёт на главную, а не на 404', async () => {
    vi.stubEnv('ESA_CLIENT_SECRET_PORTAL', undefined)
    const res = await POST(post())

    expect(res.status).not.toBe(404)
    expect(res.headers.get('location')).toBe('https://portal.example/')
  })

  it('битый ESA_ISSUER_URL — тоже не 404: сессия гасится', async () => {
    // Опечатка в адресе ЕСА — это «клиент не настроен», а не «маршрута нет».
    vi.stubEnv('ESA_ISSUER_URL', 'esa.example')
    const res = await POST(post())

    expect(res.status).toBe(303)
    expect(sessionCookie(res)).toContain('Max-Age=0')
  })

  it('настроенный клиент ЕСА — выход ведёт на end_session ЕСА (поведение прежнее)', async () => {
    const res = await POST(post())

    expect(res.status).toBe(303)
    const location = res.headers.get('location') ?? ''
    expect(location.startsWith('https://esa.example/oidc/logout')).toBe(true)
    expect(sessionCookie(res)).toContain('Max-Age=0')
  })

  it('ЕСА недоступна — выход из портала, редирект на главную (поведение прежнее)', async () => {
    // Другой issuer: документ discovery кэшируется на процесс (час), и при том
    // же issuer тест получил бы кэш из соседнего теста, а не сбой сети.
    vi.stubEnv('ESA_ISSUER_URL', 'https://esa-down.example')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('connection refused')
      }),
    )
    const res = await POST(post())

    expect(res.status).toBe(303)
    expect(res.headers.get('location')).toBe('https://portal.example/')
    expect(sessionCookie(res)).toContain('Max-Age=0')
  })
})
