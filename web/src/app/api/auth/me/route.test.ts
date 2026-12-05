import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { sealSession } from '../../../../lib/auth/session'
import { GET } from './route'

// GET /api/auth/me — «кто вошёл» для кнопки в шапке.
//
// Правило (промт КАРМАНА #1375): «вход выключен» — это «портал не может
// выпустить сессию», а НЕ «не настроен OIDC-клиент ЕСА». Сессию портала
// подписывает его собственный секрет (`PAYLOAD_SECRET`), и клиент ЕСА к ней
// отношения не имеет.
//
// Что было. Ответ спрашивался по конфигурации OIDC-клиента ЕСА: при незаданном
// или битом `ESA_CLIENT_SECRET_PORTAL` / `ESA_ISSUER_URL` маршрут отдавал
// `{enabled:false}` — хотя парольный вход и возврат из ВК-входа от этого
// клиента НЕ зависят, и сессия портала была живая. В шапке
// (`components/AuthBadge.tsx`) при `enabled:false}` не рендерилось НИЧЕГО:
// ни «Выйти», ни имени жителя — выйти из портала было нельзя.

const SECRET = 'payload-secret'

const SESSION = {
  sub: '11111111-1111-1111-1111-111111111111',
  email: 'ivan@example.com',
  name: 'Иван',
  exp: Math.floor(Date.now() / 1000) + 3600,
}

const get = (cookie?: string): NextRequest =>
  new NextRequest('https://portal.example/api/auth/me', {
    headers: cookie ? { cookie } : {},
  })

describe('GET /api/auth/me', () => {
  beforeEach(() => {
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'https://portal.example')
    vi.stubEnv('ESA_ISSUER_URL', 'https://esa.example')
    vi.stubEnv('ESA_CLIENT_SECRET_PORTAL', 'client-secret')
    vi.stubEnv('PAYLOAD_SECRET', SECRET)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('живая сессия видна, даже если OIDC-клиент ЕСА не настроен', async () => {
    vi.stubEnv('ESA_CLIENT_SECRET_PORTAL', undefined)
    const cookie = `__Host-vm_resident=${sealSession(SESSION, SECRET)}`
    const res = await GET(get(cookie))

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      enabled: true,
      user: { name: 'Иван', email: 'ivan@example.com' },
    })
  })

  it('битый ESA_ISSUER_URL — живая сессия всё равно видна', async () => {
    vi.stubEnv('ESA_ISSUER_URL', 'esa.example')
    const cookie = `__Host-vm_resident=${sealSession(SESSION, SECRET)}`
    const res = await GET(get(cookie))

    expect(await res.json()).toMatchObject({ enabled: true })
  })

  it('без секрета подписи сессии вход выключен — живой сессии быть не может', async () => {
    vi.stubEnv('PAYLOAD_SECRET', undefined)
    const res = await GET(get())

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ enabled: false, user: null })
  })

  it('сессии нет — вход включён, но жителя нет', async () => {
    const res = await GET(get())

    expect(await res.json()).toEqual({ enabled: true, user: null })
  })

  it('просроченная сессия — как её нет', async () => {
    const expired = { ...SESSION, exp: Math.floor(Date.now() / 1000) - 60 }
    const cookie = `__Host-vm_resident=${sealSession(expired, SECRET)}`
    const res = await GET(get(cookie))

    expect(await res.json()).toEqual({ enabled: true, user: null })
  })
})
