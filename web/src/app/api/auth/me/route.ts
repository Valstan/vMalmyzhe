import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'

import { openSession, publicProfile, readSessionCookie } from '../../../../lib/auth/session'
import { portalSessionSecret } from '../_shared'

// GET /api/auth/me — кто вошёл, для кнопки в шапке. Страницы портала остаются
// статичными: cookie читается только здесь, клиентом после загрузки.
// { enabled: false }         — вход выключен (нет секрета подписи сессии портала)
// { enabled: true, user }    — user: { name, email } | null
export const dynamic = 'force-dynamic'

export const GET = async (req: NextRequest): Promise<Response> => {
  const noStore = { headers: { 'Cache-Control': 'no-store' } }
  // «Вход выключен» — это «портал не может выпустить сессию», а НЕ «не настроен
  // OIDC-клиент ЕСА» (промт КАРМАНА #1375). Сессию портала подписывает его
  // СОБСТВЕННЫЙ секрет (`PAYLOAD_SECRET`), и клиент ЕСА к ней отношения не имеет.
  //
  // Что было. Ответ спрашивался по конфигурации OIDC-клиента ЕСА, то есть при
  // незаданном или битом `ESA_CLIENT_SECRET_PORTAL` / `ESA_ISSUER_URL` маршрут
  // отдавал `{enabled:false}` — хотя парольный вход и возврат из ВК-входа от
  // этого клиента НЕ зависят (они ходят во внутренний API ЕСА) и сессия портала
  // была живая. В шапке (`components/AuthBadge.tsx`) при `enabled:false}` не
  // рендерилось НИЧЕГО: ни «Выйти», ни имени жителя — то есть выйти из портала
  // было нельзя.
  const secret = portalSessionSecret()
  if (!secret) return NextResponse.json({ enabled: false, user: null }, noStore)

  const session = openSession(
    readSessionCookie((name) => req.cookies.get(name)?.value),
    secret,
    Math.floor(Date.now() / 1000),
  )
  return NextResponse.json(
    { enabled: true, user: session ? publicProfile(session) : null },
    noStore,
  )
}
