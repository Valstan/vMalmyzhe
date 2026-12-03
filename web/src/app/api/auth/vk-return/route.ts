import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'

import { esaMe, esaSessionCookieName } from '../../../../lib/auth/esaInternal'
import { sanitizeNextPath } from '../../../../lib/auth/nextPath'
import { sessionFromEsaUser } from '../../../../lib/auth/session'
import { siteBaseUrl } from '../../../../lib/site'
import { portalSessionSecret, setPortalSessionCookie } from '../_shared'

// GET /api/auth/vk-return — возврат из ВК-входа на портал.
//
// ВК-диалог по устройству единого входа всегда заземляется на issuer (ЕСА), и
// там ЕСА сама ставит зонную cookie сессии. Дальше ЕСА возвращает человека на
// портал — и портал забирает ЭТУ ЖЕ cookie (домен зоны, поэтому браузер
// присылает её и на вмалмыже.рф), спрашивает у ЕСА «кто это» по внутреннему
// API и заводит свою сессию.
//
// Пароль и токены ВК через портал не ходят: сессионный токен ЕСА — opaque,
// подпись у него своя.
export const dynamic = 'force-dynamic'

export const GET = async (req: NextRequest): Promise<Response> => {
  // Адрес для редиректов — по общему правилу базового URL (lib/site.ts):
  // NEXT_PUBLIC_SERVER_URL, иначе origin самого запроса. Прежний фолбэк ('/')
  // был НЕ валидной базой URL: `new URL(path, '/')` бросает, и отказ (нет
  // сессии ЕСА) отдавал 500 вместо редиректа на страницу входа. Правило было
  // написано здесь копией и ещё в двух маршрутах входа (промт КАРМАНА #725).
  const serverUrl = siteBaseUrl(req.nextUrl.origin)

  const token = req.cookies.get(esaSessionCookieName())?.value
  if (!token) {
    return NextResponse.redirect(new URL('/login?error=session', serverUrl), 303)
  }

  const me = await esaMe(token)
  if (!me.ok) {
    console.error(`[auth/vk-return] ЕСА не узнала сессию: ${me.code}`)
    return NextResponse.redirect(new URL('/login?error=session', serverUrl), 303)
  }

  const secret = portalSessionSecret()
  if (!secret) {
    console.error('[auth/vk-return] нет PAYLOAD_SECRET — сессию портала не записать')
    return NextResponse.redirect(new URL('/login?error=unavailable', serverUrl), 303)
  }

  // Гард возврата — общий с остальными входами (`lib/auth/nextPath.ts`).
  const next = sanitizeNextPath(req.nextUrl.searchParams.get('next')) ?? '/'
  const res = NextResponse.redirect(new URL(next, serverUrl), 303)
  setPortalSessionCookie(res, sessionFromEsaUser(me.value, Math.floor(Date.now() / 1000)), secret)
  return res
}
