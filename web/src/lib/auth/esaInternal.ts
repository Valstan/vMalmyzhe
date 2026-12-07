// ── Внутренний API ЕСА: клиент серверной стороны ───────────────────────────
//
// ЕСА (единая система авторизации экосистемы вМалмыже.рф) живёт отдельным
// сервисом на этом же боксе и слушает loopback. Портал ходит к нему от сервера
// к серверу: пароль посетителя не уходит в браузер и не ходит через интернет,
// а вход остаётся общим для всей зоны .вмалмыже.рф.
//
// Граница: /internal/* сервис отдаёт ТОЛЬКО с loopback и только с общим
// токеном; nginx наружу эти пути не проксирует (см. deploy/nginx/esa.conf).
// Наружу у портала — только /api/auth/*, которые зовут этот модуль.
//
// Адрес и токен живут в prod-env (D-038: никаких дефолтов-литералов —
// пустое значение должно падать, а не подставлять адрес). Нет конфигурации —
// портал живёт без входа (graceful-degrade, как и с клиентским секретом).
//
// ⚠️ «Значение переменной окружения задано?» спрашивается по общему правилу
// портала (`lib/envValue.ts::isEnvValueSet`) — пустое или ПРОБЕЛЬНОЕ значение
// «не задано». Правило одно на портал (промт КАРМАНА #1198); прежде оно было
// написано здесь своими словами в четырёх местах.

import { normalizeUrl } from '../address.mjs'
import { envValueOr } from '../envValue'

export type EsaUser = {
  sub: string
  login: string
  email: string | null
  // Флаг подтверждения адреса: портал кладёт email в сессию только при true
  // (анти-захват — неподтверждённый адрес не показываем и не храним).
  email_verified?: boolean
  display_name: string | null
  role: string
}

// Описание cookie сессии ЕСА: портал ставит её ровно как её описал сервис.
// Наша подпись тут ни при чём — значение ЕСА подписала сама.
//
// ⚠️ Атрибуты (httpOnly, sameSite, secure, path, domain, maxAge) берём из
// описания, а не пишем у себя: правило «как выглядит кука сессии ЕСА» живёт
// в сервисе (esa/app/auth.py::session_cookie), и две копии правила разъезжаются
// (промт КАРМАНА #526). Старый сервис (без новых полей) — работает: значения
// подставляются по умолчанию, как и раньше.
export type EsaSessionCookie = {
  name: string
  value: string
  domain: string | null
  path: string
  secure: boolean
  max_age: number
  /** httpOnly — сервис ЕСА (новое поле; у старого сервиса его нет). */
  http_only?: boolean
  /** sameSite — сервис ЕСА (новое поле; у старого сервиса его нет). */
  same_site?: string
}

export type EsaService = {
  title: string
  emoji: string
  url: string
  desc: string
}

export type EsaAuthResult = {
  ok: true
  user: EsaUser
  session: EsaSessionCookie
}

type EsaAuthFailure = {
  ok: false
  status: number
  code: string
}

export type EsaResult<T> = { ok: true; value: T } | { ok: false; status: number; code: string }

const TIMEOUT_MS = 5_000

// Правило «адрес сервиса из окружения» — ОДНО место на портал (промт КАРМАНА
// #1338).
//
// Причина. Правило было написано ДВАЖДЫ, символ в символ одно и то же:
// `esaInternalUrl` (адрес внутреннего API) и `esaPublicUrl` (публичный адрес
// для ВК-входа). Копия копии: правка в одной не доезжала до другой — решение
// «срезать ли хвостовой слэш» или «считать ли пробельное значение заданным»
// могло поменяться в одной половине и разойтись с другой. Ровно тот дефект
// («правка в одной копии — не правка, а расхождение»), который проект закрывает
// для адресов новости и рубрики (#1282, #1295) и для правила «какой адрес у
// ЕСА» (#1338).
//
// Правило: значение из окружения (пустое или ПРОБЕЛЬНОЕ — «не задано», см.
// `lib/envValue.ts`); заданное значение должно разбираться как http(s)-адрес
// без query и fragment; «не задано» или «не адрес» — адреса нет (null).
//
// ⚠️ И адрес из окружения — это АДРЕС (промт КАРМАНА #1466). Прежде здесь
// проверялось только «задано ли значение»: опечатка в prod-env
// («вход.вмалмыже.рф» без схемы, «javascript:…», «//чужой.дом») доезжала до
// `href` на публичной странице входа как есть — то есть по ссылке «Войти через
// ВК ID» человек мог уйти с сайта на чужой дом, а в журнале не было ни строки.
// Теперь адрес проверяется тем же правилом, что и issuer ЕСА и адрес сайта
// (`lib/address.mjs::normalizeUrl`, plain ESM: правило одно на портал), а отказ
// называет свой факт.
//
// Одна строка в журнале на ПРИЧИНУ, а не на каждый запрос: конфиг читается на
// каждом запросе, и без этого журнал заливался бы одинаковыми строками (то же,
// что с отказом конфигурации ЕСА в `lib/auth/esa.ts`).
const reportedAddressFailures = new Set<string>()

const esaAddressFromEnv = (name: string, raw: string | undefined): string | null => {
  const value = envValueOr(raw, '')
  if (!value) return null
  const address = normalizeUrl(value)
  if (!address) {
    if (!reportedAddressFailures.has(name)) {
      reportedAddressFailures.add(name)
      console.error(`[esa] ${name} не разбирается как http(s)-адрес — считаем его «не задан»`)
    }
    return null
  }
  return address
}

// Адрес внутреннего API ЕСА. Без дефолта: неизвестный адрес — это «входа нет»,
// а не «вход куда-то попал».
//
// ⚠️ Значение переменной окружения спрашивается по общему правилу портала
// (`lib/envValue.ts::isEnvValueSet`): пустое или ПРОБЕЛЬНОЕ — «не задано».
// Причина (промт КАРМАНА #1198): правило было написано здесь своими словами
// (`(process.env.X || '').trim()`) — копия общего правила, и копии разъезжаются
// с каноном. Так же читает окружение сервис ЕСА (`esa/app/config.py::_env`).
export const esaInternalUrl = (): string | null =>
  esaAddressFromEnv('ESA_INTERNAL_URL', process.env.ESA_INTERNAL_URL)

// Общий токен сервер-сервер. Пустой = внутренний API недоступен.
const esaInternalToken = (): string => envValueOr(process.env.ESA_INTERNAL_TOKEN, '')

// Имя cookie сессии ЕСА: по ней портал читает зонную cookie из браузера.
//
// ⚠️ Правило было написано дважды и по-разному: сервис ЕСА читал переменную
// `ESA_SESSION_COOKIE` (esa/app/config.py), а портал — `ESA_SESSION_COOKIE_NAME`.
// Две копии одного правила: переименование cookie на одной стороне тихо
// ломало вход на другой (портал искал бы не ту cookie и не узнал бы
// посетителя). Теперь обе стороны читают каноническое имя первым, а второе
// оставлено как запасное.
//
// Правило — ОДНО на обе стороны границы (сервис ЕСА: app/config.py::_env):
// берётся ПЕРВАЯ непустая (не пробельная) переменная из списка, иначе
// дефолт. Пробельная — как «не задана».
//
// Почему это важно именно здесь. Cookie сессии ЕСА портал СТАВИТ по имени из
// ответа сервиса (app/api/auth/password/route.ts), а ЧИТАЕТ — по правилу ниже.
// Пока правила различались, человек входил и тут же терял сессию, молча: сервис
// ставил cookie «legacy_name», а портал искал «setka_session» (пробельное
// значение канонической переменной портал считал «заданным» и уходил в
// дефолт, минуя запасное имя). Расхождение было не видно нигде, кроме этого
// места — поэтому оно и живёт в одном правиле, а не в двух.
const SESSION_COOKIE_ENV_NAMES = ['ESA_SESSION_COOKIE', 'ESA_SESSION_COOKIE_NAME'] as const
const DEFAULT_SESSION_COOKIE_NAME = 'setka_session'

export const esaSessionCookieName = (): string => {
  for (const name of SESSION_COOKIE_ENV_NAMES) {
    const value = envValueOr(process.env[name], '')
    if (value) return value
  }
  return DEFAULT_SESSION_COOKIE_NAME
}

// Код отказа по HTTP-статусу: сервис отвечает `detail` текстом, а машинный
// код причины (если он есть в теле) — приоритетнее.
//
// ⚠️ 422 — отказ по проверке тела, а не поломка сервиса (промт КАРМАНА #544).
// Без него код отказа падал в запасной 'unavailable', и портал показывал
// «Единая система авторизации сейчас недоступна» — то есть говорил неправду:
// сервис жив, он отказал по существу («проверьте логин и пароль»).
const STATUS_CODES: Record<number, string> = {
  400: 'invalid_request',
  401: 'invalid_credentials',
  403: 'invalid_invite',
  409: 'login_taken',
  422: 'invalid_request',
  429: 'rate_limited',
}

const parseFailure = (status: number, body: unknown): EsaAuthFailure => {
  const explicit =
    body && typeof body === 'object' && 'code' in body && typeof body.code === 'string'
      ? body.code
      : null
  return { ok: false, status, code: explicit ?? STATUS_CODES[status] ?? 'unavailable' }
}

// Один вызов транспорта: адрес, общий токен, таймаут, без кэша.
// ⚠️ Раньше ошибка транспорта глоталась молча (`catch { return null }`):
// «вход недоступен» выглядело как «сервис упал» без единой строчки в журнале —
// а ломаться могло что угодно (ЕСА не поднялась, сеть, таймаут). Теперь
// причина в журнале (без секретов: только путь и текст ошибки).
const call = async (
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<Response | null> => {
  const base = esaInternalUrl()
  const token = esaInternalToken()
  if (!base || !token) return null
  try {
    return await fetch(`${base}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        'X-ESA-Internal-Token': token,
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
        ...headers,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      cache: 'no-store',
    })
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err)
    console.error(`[esa] ${path}: внутренний API недоступен: ${reason}`)
    return null
  }
}

// Вход по логину и паролю. `code` в отказе: 'invalid_credentials' — неверная
// пара, 'unavailable' — сервис недоступен, 'invalid_request' — плохие данные.
export const esaLogin = async (
  login: string,
  password: string,
): Promise<EsaResult<EsaAuthResult>> => {
  const res = await call('/internal/auth/login', { login, password })
  if (!res) return { ok: false, status: 0, code: 'unavailable' }
  const payload = (await res.json().catch(() => null)) as EsaAuthResult | null
  if (!res.ok || !payload || payload.ok !== true) {
    return parseFailure(res.status, payload)
  }
  return { ok: true, value: payload }
}

// Регистрация посетителя. Инвайт-код нужен, только если сервис его требует.
export const esaRegister = async (input: {
  login: string
  password: string
  email?: string
  invite_code?: string
}): Promise<EsaResult<EsaAuthResult>> => {
  const res = await call('/internal/auth/register', input)
  if (!res) return { ok: false, status: 0, code: 'unavailable' }
  const payload = (await res.json().catch(() => null)) as EsaAuthResult | null
  if (!res.ok || !payload || payload.ok !== true) {
    return parseFailure(res.status, payload)
  }
  return { ok: true, value: payload }
}

// Кто вошёл: портал отдаёт ЕСА значение зонной cookie и получает профиль.
// Тот же `call`, что и у входа/регистрации: раньше здесь была своя копия
// fetch-блока (свой try/catch, свой таймаут) — правку вносили в одну копию.
export const esaMe = async (sessionToken: string): Promise<EsaResult<EsaUser>> => {
  if (!sessionToken) return { ok: false, status: 0, code: 'unavailable' }
  const res = await call('/internal/auth/me', undefined, { 'X-ESA-Session': sessionToken })
  if (!res) return { ok: false, status: 0, code: 'unavailable' }
  const payload = (await res.json().catch(() => null)) as { user?: EsaUser } | null
  if (!res.ok || !payload?.user) {
    return parseFailure(res.status, payload)
  }
  return { ok: true, value: payload.user }
}

// Каталог сервисов экосистемы — один источник (владеет им сервис ЕСА).
export const esaServices = async (): Promise<EsaResult<EsaService[]>> => {
  const res = await call('/internal/services')
  if (!res) return { ok: false, status: 0, code: 'unavailable' }
  const payload = (await res.json().catch(() => null)) as { services?: EsaService[] } | null
  if (!res.ok || !Array.isArray(payload?.services)) {
    return parseFailure(res.status, payload)
  }
  return { ok: true, value: payload.services }
}

// Публичный адрес ЕСА для ВК-входа: браузер идёт туда сам, без прокси.
// Тот же адрес из окружения — тем же правилом (`esaAddressFromEnv` выше).
export const esaPublicUrl = (): string | null =>
  esaAddressFromEnv('ESA_PUBLIC_URL', process.env.ESA_PUBLIC_URL)
