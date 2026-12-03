import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GET } from './route'

// GET /api/auth/callback — возврат из ЕСА по OIDC.
//
// Проверка — про транзакционную cookie (промт КАРМАНА #1134).
//
// Причина. Транзакционная cookie `vm_oidc_tx` (state, nonce, PKCE-verifier)
// ставится в `api/auth/start/route.ts` с `Secure` — на проде схема HTTPS. А
// гашение (`api/auth/_shared.ts::clearTxCookie`) шло БЕЗ `Secure`.
//
// По RFC 6265bis (§5.6, модель хранения) небезопасная cookie не перезаписывает
// безопасную: если в хранилище есть cookie с тем же именем, доменом и путём,
// а у новой cookie флаг secure-only снят, а у старой — установлен, то есть
// НОВУЮ cookie браузер ИГНОРИРУЕТ целиком. То есть удаление не удаляло:
// подписанная транзакция жила в браузере до конца своего срока (10 минут)
// вместо того, чтобы исчезнуть сразу.
//
// Ровно эту граблю проект уже знает и уже обошёл для сессии жителя:
// `clearSessionCookie` перезаписывает cookie полным набором атрибутов, а не
// через «удаление». Для транзакционной cookie правило было написано копией —
// и копия была неверной.

const DISCOVERY = {
  issuer: 'https://esa.example',
  authorization_endpoint: 'https://esa.example/oidc/authorize',
  token_endpoint: 'https://esa.example/oidc/token',
  jwks_uri: 'https://esa.example/.well-known/jwks.json',
}

/**
 * Атрибуты, по которым браузер СОПОСТАВЛЯЕТ cookie при удалении.
 *
 * Имя, домен и путь — по ним ищется запись в хранилище; `Secure` — правило
 * «небезопасная cookie не перезаписывает безопасную». Срок (`Max-Age`,
 * `Expires`) к сопоставлению не относится: это про то, сколько cookie живёт.
 */
const MATCH_ATTRS = ['Path', 'Secure', 'HttpOnly', 'SameSite'] as const

const matchingAttrs = (header: string): string[] =>
  MATCH_ATTRS.filter((name) =>
    header.split(';').some((part) => {
      const piece = part.trim().toLowerCase()
      // Атрибут-флаг (`Secure`, `HttpOnly`) — без значения; атрибут-пара
      // (`Path=/…`, `SameSite=lax`) — со значением.
      return piece === name.toLowerCase() || piece.startsWith(`${name.toLowerCase()}=`)
    }),
  ).sort()

describe('GET /api/auth/callback', () => {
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

  it('при отказе транзакционная cookie гасится теми же атрибутами, что и ставилась', async () => {
    // Отказ без code/state — самый частый путь (человек вернулся не туда или
    // ЕСА ошиблась). Он тоже обязан убрать транзакцию из браузера.
    const res = await GET(new NextRequest('https://portal.example/api/auth/callback'))

    expect(res.status).toBe(302)
    const setCookie = res.headers.get('set-cookie') ?? ''
    expect(setCookie).toContain('vm_oidc_tx=')
    // Secure — обязателен: без него браузер не удалит cookie (см. причину выше).
    expect(setCookie).toContain('Secure')
    // Path — тот же, что при установке: иначе браузер удалит другую cookie.
    expect(setCookie).toContain('Path=/api/auth')
    expect(setCookie).toContain('Max-Age=0')
  })

  it('набор атрибутов при установке и при гашении — один', async () => {
    // Набор атрибутов — ОДНО место (`_shared.ts::txCookieAttrs`): ставит его
    // маршрут `/api/auth/start`, гасит — `/api/auth/callback`. Если наборы
    // разойдутся, браузер перестанет сопоставлять cookie при удалении.
    const { GET: start } = await import('../start/route')
    const startRes = await start(
      new NextRequest('https://portal.example/api/auth/start?next=/news'),
    )
    const clearRes = await GET(new NextRequest('https://portal.example/api/auth/callback'))

    const setHeader = startRes.headers.get('set-cookie') ?? ''
    const clearHeader = clearRes.headers.get('set-cookie') ?? ''

    expect(matchingAttrs(setHeader)).toEqual(['HttpOnly', 'Path', 'SameSite', 'Secure'])
    expect(matchingAttrs(clearHeader)).toEqual(matchingAttrs(setHeader))
  })
})
