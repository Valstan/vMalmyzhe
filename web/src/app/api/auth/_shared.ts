import { NextResponse } from 'next/server'

import type { EsaConfig } from '../../../lib/auth/esa'
import { ESA_SECRET_NAME, getEsaConfig } from '../../../lib/auth/esa'
import type { ResidentSession } from '../../../lib/auth/session'
import {
  SESSION_COOKIE,
  SESSION_COOKIE_ATTRS,
  SESSION_MAX_AGE_S,
  sealSession,
} from '../../../lib/auth/session'
import { isEnvValueSet } from '../../../lib/envValue'
import { ensureSecret } from '../../../lib/secretsVault'
import { siteBaseUrl } from '../../../lib/site'

// Общее для маршрутов /api/auth/*: конфиг ЕСА + секрет подписи cookie.
// Нет секрета ЕСА → вход выключен, маршрутов «нет» (404): портал живёт без входа.
export const TX_COOKIE = 'vm_oidc_tx'
export const TX_COOKIE_PATH = '/api/auth'

export type AuthEnv = { cfg: EsaConfig; secret: string; serverUrl: string }

/**
 * Секрет подписи сессии портала — ОДНО место на портал.
 *
 * Причина (промт КАРМАНА #1115). Правило «взять секрет подписи cookie
 * портала» было написано ТРИЖДЫ: здесь (`authEnv`), копией в
 * `api/auth/password/route.ts` и копией в `api/auth/vk-return/route.ts` —
 * копия копии: правка в одной копии не доезжала до другой (например, смена
 * способа чтения окружения — тихо ломала бы один из входов).
 *
 * «Секрет есть» — по общему правилу портала (`lib/envValue.ts`): пустое или
 * ПРОБЕЛЬНОЕ значение — «не задано» (канон проекта). Раньше здесь стояла
 * проверка «значение есть» (`!secret`), то есть пробельное значение
 * считалось секретом: сессия жителя подписывалась пробелами — то есть её
 * мог подделать кто угодно, кто знает эти пробелы.
 *
 * ⚠️ Значение НЕ обрезается: подпись должна совпадать байт в байт с той, чем
 * подписаны уже выданные сессии.
 */
export const portalSessionSecret = (): string | null => {
  const secret = process.env.PAYLOAD_SECRET
  return isEnvValueSet(secret) ? secret : null
}

// Секрет ЕСА выпущен Сарафаном и живёт в комнате КАРМАНа — в prod-env его может
// не быть вовсе (D-061, амендмент спеки 03.09). Поэтому перед чтением конфига
// даём клиенту комнаты шанс до-тянуть значение: в норме это ноль сетевых вызовов
// (секрет уже в окружении), после ротации — включение без рестарта процесса.
export const authEnv = async (fallbackOrigin: string): Promise<AuthEnv | null> => {
  await ensureSecret(ESA_SECRET_NAME)
  const cfg = getEsaConfig()
  const secret = portalSessionSecret()
  if (!cfg || !secret) return null
  // База редиректов — по общему правилу базового URL (lib/site.ts): с
  // env-переменной берётся она, без неё — origin текущего запроса. Прежде
  // здесь была копия этого правила, и такие же копии жили ещё в двух
  // маршрутах входа (промт КАРМАНА #725).
  return { cfg, secret, serverUrl: siteBaseUrl(fallbackOrigin) }
}

export const isSecure = (env: AuthEnv): boolean => env.cfg.redirectUri.startsWith('https://')

export const clearTxCookie = (res: NextResponse): void => {
  res.cookies.set(TX_COOKIE, '', { path: TX_COOKIE_PATH, maxAge: 0 })
}

// Гасим сессию: `__Host-` — явной перезаписью с теми же атрибутами, что при
// установке. `.delete()` фреймворка без `Secure` браузер отвергнет, и сессия
// переживёт «Выйти» (письмо brain 05.09).
export const clearSessionCookie = (res: NextResponse): void => {
  res.cookies.set(SESSION_COOKIE, '', { ...SESSION_COOKIE_ATTRS, maxAge: 0 })
}

// Ставим сессию портала. Общее для входа по паролю и возврата из ВК-входа:
// обе половины заканчиваются ровно этим — подпись PAYLOAD_SECRET'ом, `__Host-`
// cookie с теми же атрибутами, что и при гашении, и тем же сроком.
export const setPortalSessionCookie = (
  res: NextResponse,
  session: ResidentSession,
  secret: string,
): void => {
  res.cookies.set(SESSION_COOKIE, sealSession(session, secret), {
    ...SESSION_COOKIE_ATTRS,
    maxAge: SESSION_MAX_AGE_S,
  })
}
