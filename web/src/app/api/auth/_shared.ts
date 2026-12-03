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

/** Путь транзакционной cookie — только маршрутам `/api/auth/*`. */
const TX_COOKIE_PATH = '/api/auth'

/** Срок транзакционной cookie — 10 минут (диалог входа с ЕСА). */
const TX_COOKIE_MAX_AGE_S = 600

/**
 * Атрибуты транзакционной cookie — ОДНО место (промт КАРМАНА #1134).
 *
 * Причина. Набор атрибутов был написан ДВАЖДЫ: в `api/auth/start/route.ts`
 * (установка) и в `api/auth/_shared.ts` (гашение) — копия копии. И копия была
 * неверной: гашение забыло `Secure`.
 *
 * Что это значило на живом сайте. Транзакционная cookie (`state`, `nonce`,
 * PKCE-verifier) ставится с `Secure` — на проде схема HTTPS. Гашение шло без
 * него, а по RFC 6265bis (§5.6, модель хранения) **небезопасная cookie не
 * перезаписывает безопасную**: если в хранилище есть cookie с тем же именем,
 * доменом и путём, а у новой флаг secure-only снят, а у старой установлен, то
 * новую cookie браузер ИГНОРИРУЕТ целиком. То есть удаление не удаляло:
 * подписанная транзакция жила в браузере до конца своего срока (10 минут)
 * вместо того, чтобы исчезнуть сразу.
 *
 * Ровно эту граблю проект уже знает для сессии жителя: `clearSessionCookie`
 * перезаписывает cookie полным набором атрибутов, а не «удаляет» её. Здесь
 * то же самое — и набор берётся из одного места для установки и для гашения,
 * чтобы браузер сопоставлял cookie по тем же признакам.
 *
 * `secure` — не константа: на проде схема HTTPS, а на локальной разработке
 * http. Решает его `isSecure` (по redirect_uri клиента ЕСА) — тот же признак,
 * по которому cookie и была поставлена.
 */
const txCookieAttrs = (secure: boolean) => ({
  httpOnly: true,
  sameSite: 'lax' as const,
  secure,
  path: TX_COOKIE_PATH,
})

/** Поставить транзакционную cookie (диалог входа с ЕСА). */
export const setTxCookie = (res: NextResponse, value: string, secure: boolean): void => {
  res.cookies.set(TX_COOKIE, value, { ...txCookieAttrs(secure), maxAge: TX_COOKIE_MAX_AGE_S })
}

/**
 * Гасить транзакционную cookie — перезаписью с тем же набором атрибутов.
 *
 * ⚠️ Именно перезаписью, а не «удалением»: `res.cookies.delete()` и
 * `cookies.set(…, { maxAge: 0 })` без `Secure` браузер отвергнет (см. причину
 * выше) — и транзакция останется в браузере.
 */
export const clearTxCookie = (res: NextResponse, secure: boolean): void => {
  res.cookies.set(TX_COOKIE, '', { ...txCookieAttrs(secure), maxAge: 0 })
}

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
