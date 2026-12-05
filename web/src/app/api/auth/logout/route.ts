import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'

import { buildEndSessionUrl, getDiscovery } from '../../../../lib/auth/oidc'
import { clearSessionCookie, logoutEnv } from '../_shared'

// POST /api/auth/logout — снять сессию жителя и погасить сессию ЕСА.
// POST, не GET: чтобы ссылка с чужого сайта не разлогинивала (sameSite=lax
// cookie на GET доедет).
//
// Два шага, и первый не зависит от второго: наша cookie снимается ВСЕГДА, даже
// если ЕСА недоступна или ещё не умеет end_session — тогда человек просто
// возвращается на портал вышедшим отсюда (старое поведение, мандат brain 04.09
// его не отменяет, а расширяет). Редирект 303: POST превращается в GET, а
// end_session ЕСА — GET-эндпоинт.
//
// ⚠️ Именно это обещание и НЕ выполнялось (промт КАРМАНА #1375). Перед гашением
// стоял гейт «настроен ли OIDC-клиент ЕСА» → 404: при незаданном или битом
// `ESA_CLIENT_SECRET_PORTAL` / `ESA_ISSUER_URL` выход отвечал 404, и сессия
// портала (срок 30 дней) оставалась жить — выйти из портала было нельзя.
//
// При этом парольный вход (`api/auth/password`) и возврат из ВК-входа
// (`api/auth/vk-return`) от OIDC-клиента ЕСА НЕ зависят: они ходят во
// ВНУТРЕННИЙ API ЕСА (`lib/auth/esaInternal.ts`) и нуждаются в
// `ESA_INTERNAL_URL`/`ESA_INTERNAL_TOKEN` и `PAYLOAD_SECRET`. То есть в этом
// состоянии посетитель ВХОДИЛ на портал (сессия выдавалась), а «Выйти»
// отвечал 404. Теперь гейт стоит только там, где он и нужен, — на браузерном
// OIDC-входе (`/api/auth/start`, `/api/auth/callback`).
export const dynamic = 'force-dynamic'

export const POST = async (req: NextRequest): Promise<Response> => {
  // Клиент ЕСА здесь НЕОБЯЗАТЕЛЕН: без него выход всё равно гасит сессию
  // портала и возвращает на главную (см. `logoutEnv`).
  const { cfg, serverUrl } = await logoutEnv(req.nextUrl.origin)

  const home = new URL('/', serverUrl).toString()
  let target = home
  if (cfg) {
    try {
      target = buildEndSessionUrl(cfg, await getDiscovery(cfg)) ?? home
    } catch (err) {
      // ЕСА недоступна — выходим хотя бы из портала, деталей наружу не раскрываем.
      console.error('[auth/logout]', err instanceof Error ? err.message : err)
    }
  }

  const res = NextResponse.redirect(target, 303)
  clearSessionCookie(res)
  return res
}
