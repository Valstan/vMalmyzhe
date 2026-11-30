import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GET } from './route'

// GET /api/auth/vk-return — возврат из ВК-входа на портал.
//
// Здесь те же два дефекта, что и в /api/auth/password (общий контур входа):
// open-redirect через `next` с обратным слэшем и падение на отказе, когда
// NEXT_PUBLIC_SERVER_URL не задан.

const ESA_USER = {
  sub: '11111111-1111-1111-1111-111111111111',
  login: 'ivan',
  email: 'ivan@example.com',
  email_verified: true,
  display_name: 'Иван',
  role: 'radar',
}

const get = (query = '', origin = 'https://portal.example', withCookie = true): NextRequest =>
  new NextRequest(`${origin}/api/auth/vk-return${query}`, {
    headers: withCookie ? { cookie: 'setka_session=esa-token' } : {},
  })

describe('GET /api/auth/vk-return', () => {
  beforeEach(() => {
    vi.stubEnv('ESA_INTERNAL_URL', 'http://127.0.0.1:9')
    vi.stubEnv('ESA_INTERNAL_TOKEN', 'internal-token')
    vi.stubEnv('PAYLOAD_SECRET', 'payload-secret')
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ user: ESA_USER }), {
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

  it('обычный возврат ведёт на запрошенный путь', async () => {
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'https://portal.example')
    const res = await GET(get('?next=/news'))

    expect(res.status).toBe(303)
    expect(res.headers.get('location')).toBe('https://portal.example/news')
  })

  it('next с обратным слэшем не уводит на чужой дом', async () => {
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', 'https://portal.example')
    const res = await GET(get('?next=/\\evil.example'))

    expect(res.status).toBe(303)
    const location = res.headers.get('location') ?? ''
    expect(location.startsWith('https://portal.example/')).toBe(true)
    expect(new URL(location).host).toBe('portal.example')
  })

  it('без NEXT_PUBLIC_SERVER_URL отказ — редирект на страницу входа, а не 500', async () => {
    vi.stubEnv('NEXT_PUBLIC_SERVER_URL', undefined)
    const res = await GET(get('', 'https://portal.example', false))

    expect(res.status).toBe(303)
    expect(res.headers.get('location')).toBe('https://portal.example/login?error=session')
  })
})
