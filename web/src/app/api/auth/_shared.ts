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
 * Правило «настроен ли вход портала» — ОДНО место на портал
 * (промт КАРМАНА #1375).
 *
 * Причина. Правило «вход настроен / не настроен» отвечало на ДВА разных
 * вопроса одним и тем же способом — по конфигурации OIDC-клиента ЕСА
 * (`getEsaConfig()`). Ответы на эти вопросы РАЗНЫЕ:
 *
 *   * браузерный OIDC-вход (`/api/auth/start`, `/api/auth/callback`) — нужен
 *     клиент ЕСА (секрет, issuer, redirect_uri) И секрет подписи сессии;
 *   * выход (`/api/auth/logout`) — нужен только клиент ЕСА, и то
 *     НЕОБЯЗАТЕЛЬНО: сессию портала гасить надо ВСЕГДА (она подписана
 *     секретом ПОРТАЛА, а не ЕСА);
 *   * «кто вошёл» (`/api/auth/me`) — нужен только секрет подписи сессии
 *     портала: клиент ЕСА к живой сессии отношения не имеет.
 *
 * Что из этого было. Один и тот же вопрос задавался по конфигурации
 * OIDC-клиента ЕСА в трёх маршрутах — и в одном из них ответ был неверным.
 * Парольный вход (`api/auth/password`) и возврат из ВК-входа
 * (`api/auth/vk-return`) ходят во ВНУТРЕННИЙ API ЕСА
 * (`lib/auth/esaInternal.ts`) и от OIDC-клиента НЕ зависят: им нужны
 * `ESA_INTERNAL_URL`/`ESA_INTERNAL_TOKEN` и `PAYLOAD_SECRET`.
 *
 * То есть при незаданном или битом `ESA_CLIENT_SECRET_PORTAL` /
 * `ESA_ISSUER_URL` посетитель ВХОДИЛ на портал (сессия `__Host-vm_resident`
 * выдавалась), а «Выйти» отвечал 404 — и `/api/auth/me` отдавал
 * `{enabled:false}`, то есть в шапке не было ни «Выйти», ни имени жителя.
 * Сессия (срок 30 дней) оставалась жить, и выйти из портала было нельзя.
 *
 * Ровно тот класс, что проект закрывает для адресов новости и рубрики
 * (#1282, #1295) и для правил cookie (#1218, #1240, #1361): «правило
 * написано один раз, но ответ на разные вопросы — разный».
 *
 * Теперь правил три, и каждое живёт в одном месте: `authEnv` (браузерный
 * OIDC-вход), `logoutEnv` (выход) и `portalSessionSecret` (сессия портала).
 */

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

// ⚠️ `authEnv` — про БРАУЗЕРНЫЙ OIDC-вход (`/api/auth/start`,
// `/api/auth/callback`): ему нужен OIDC-клиент ЕСА. Про «вход вообще» — см.
// правило выше: выход и «кто вошёл» от клиента ЕСА не зависят.
//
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

/**
 * Ответ «маршрута входа нет» (404) — ОДНО место на портал.
 *
 * Причина (промт КАРМАНА #1375). Правило «вход портала не настроен → 404»
 * было написано руками в трёх маршрутах (`start`, `callback`, `logout`) —
 * копия копии, и сканера на него не было. Копии уже разошлись по смыслу:
 * в `logout` этот ответ был НЕВЕРНЫМ (см. `logoutEnv` ниже — выход обязан
 * гасить сессию портала всегда), то есть правка в одной копии не доезжала
 * до другой ровно в том случае, когда это было важно.
 */
export const authNotFound = (): Response => new Response('Not Found', { status: 404 })

/**
 * Окружение ВЫХОДА — ОДНО место на портал (промт КАРМАНА #1375).
 *
 * Клиент ЕСА здесь НЕОБЯЗАТЕЛЕН: уход на `end_session` ЕСА — это «выйти из
 * всех сервисов зоны», а сессия ПОРТАЛА гасится в любом случае (она
 * подписана секретом портала и живёт 30 дней). Поэтому выход не должен
 * зависеть от того, настроен ли OIDC-клиент ЕСА: иначе при битом
 * `ESA_CLIENT_SECRET_PORTAL` / `ESA_ISSUER_URL` посетитель, только что
 * вошедший, выйти не мог — «Выйти» отвечал 404, а сессия оставалась жить.
 *
 * До-тяг секрета из комнаты — тот же, что у `authEnv`: секрет может лежать
 * только в комнате, и без него клиент ЕСА «не настроен» (а выход всё равно
 * работает — просто без ухода из соседних сервисов).
 */
export const logoutEnv = async (
  fallbackOrigin: string,
): Promise<{ cfg: EsaConfig | null; serverUrl: string }> => {
  await ensureSecret(ESA_SECRET_NAME)
  return { cfg: getEsaConfig(), serverUrl: siteBaseUrl(fallbackOrigin) }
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
