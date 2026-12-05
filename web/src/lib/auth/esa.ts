// ── ЕСА вМалмыже.рф (OIDC-провайдер «Радар» в Сарафане/setka) — конфиг клиента ──
//
// Контракт: brain_matrica/docs/plans/unified-auth-concept.md §4 — Authorization
// Code + PKCE (S256) + state + nonce; id_token RS256 по jwks_uri; claims
// sub / email / email_verified / name. Роли ЕСА не диктует — портал решает сам.
// Рецепт — клиент Интера (trener/web/src/lib/auth/oidc.ts, read-only, ADR-0007).
//
// Этот файл — только конфиг и redirect_uri: строка, которую код отдаёт байт в
// байт, сверяется Сарафаном тремя посимвольными сравнениями без нормализации
// (письмо brain 25.08). Сам поток (start/callback/сессия) — следующим PR.
import {
  ESA_ISSUER_DEFAULT as ESA_ISSUER_DEFAULT_SRC,
  esaIssuerUrl as esaIssuerUrlRule,
} from '../securityHeaders.mjs'
import { normalizeUrl as normalizeUrlSrc } from '../address.mjs'
import { envValueOr, isEnvValueSet } from '../envValue'
import { configuredServerUrl } from '../site'

// Issuer ЕСА живёт в `lib/securityHeaders.mjs` (plain ESM): тот же модуль
// импортирует `next.config.js` для CSP `form-action` (G311). Реэкспорт — чтобы
// существующие импорты из `./esa` не разъехались.
//
// Правило «адрес → канонический вид» — в `lib/address.mjs` (plain ESM): тем же
// правилом проверяется и issuer ЕСА, и адрес САЙТА (`lib/site.ts`), а «одно
// место» должно быть одно (промт КАРМАНА #1218).
export const ESA_ISSUER_DEFAULT: string = ESA_ISSUER_DEFAULT_SRC
export const normalizeUrl: (raw: string) => string | null = normalizeUrlSrc

export type EsaConfig = {
  issuer: string
  clientId: string
  clientSecret: string
  redirectUri: string
}

// Issuer ЕСА — вход.вмалмыже.рф — и нормализация URL живут в
// `lib/securityHeaders.mjs` (см. выше): один экземпляр на конфиг и CSP.
// Экспорт — ради одного экземпляра: тот же origin нужен CSP `form-action`
// (`next.config.js`), которая фиксируется на сборке (G311). Два места, не
// импортирующие друг друга, однажды разойдутся.

// Открытый идентификатор клиента, выданный Сарафаном 25.08.
const ESA_CLIENT_ID_DEFAULT = 'portal'

// Путь колбэка. Зарегистрирован у Сарафана в punycode-форме хоста.
const ESA_CALLBACK_PATH = '/api/auth/callback'

// Имя секрета — одно на весь код: так же он назван в комнате КАРМАНа, в
// allowlist клиента комнаты (`lib/secretsVault.ts`) и в `.env.example`.
export const ESA_SECRET_NAME = 'ESA_CLIENT_SECRET_PORTAL'

// ── Отказ «ЕСА не настроена» должен быть виден ──────────────────────────────
//
// Причина (промт КАРМАНА #1295). `getEsaConfig()` возвращает `null` в ЧЕТЫРЁХ
// случаях, и только один из них — штатный:
//
//   * секрета нет — это «вход не настроен» (graceful-degrade, портал живёт без
//     входа; так и задумано, и в этом состоянии НИЧЕГО не ломается);
//   * `ESA_ISSUER_URL` задан, но не разбирается как http(s)-адрес;
//   * `ESA_REDIRECT_URI` задан, но не разбирается как http(s)-адрес;
//   * `NEXT_PUBLIC_SERVER_URL` не задан (или задан непригодным) — тогда
//     `redirect_uri` собрать не из чего.
//
// Три последних — это ОШИБКА НАСТРОЙКИ оператора, а не штатное состояние.
// И вот что было: все три проходили МОЛЧА. Вход выключался целиком —
// `/api/auth/start`, `/api/auth/callback` и `/api/auth/logout` отвечали 404,
// `/api/auth/me` отдавал `{enabled:false}`, — и в журнале не было НИ ОДНОЙ
// строки. То есть «вход сломался» и «оператор опечатался в prod-env» выглядели
// одинаково, и узнать о поломке можно было только глазами владельца.
//
// Ровно тот класс, что проект закрывает для сброса ISR-кэша (#1282), каталога
// услуг (#1260) и ошибок чтения базы (`lib/withRetry.ts::degraded`): «не знаем»
// и «нет» — разные вещи, и отказ должен называть свой факт.
//
// Тот же класс адреса из окружения рядом уже пишет строку —
// `lib/site.ts::configuredServerUrlValue` («NEXT_PUBLIC_SERVER_URL не
// разбирается как http(s)-адрес»). То есть правило «адрес из окружения
// пригоден?» было написано дважды, и копии разошлись: одна говорит, другая
// молчит. Теперь обе называют свой факт.
//
// Одна строка на ПРИЧИНУ, а не на каждый запрос: конфиг читается на каждом
// запросе к `/api/auth/*`, и без этого журнал заливался бы одинаковыми
// строками (то же, что с кулдауном до-тяга секрета в `lib/secretsVault.ts`).
const reportedConfigFailures = new Set<string>()

/**
 * Сообщить о сломанной конфигурации ЕСА — один раз на причину.
 *
 * Поведение не меняется: конфиг остаётся `null` (вход выключен), меняется
 * только видимость отказа.
 */
const configBroken = (reason: string): null => {
  if (!reportedConfigFailures.has(reason)) {
    reportedConfigFailures.add(reason)
    console.error(`[esa] вход выключен: ${reason}`)
  }
  return null
}

// WHATWG URL Node каноникализирует хост в punycode и приводит регистр, так что
// «https://вмалмыже.рф» и «https://xn--80adkdyec4j.xn--p1ai» дают одну строку.
// Хвостовой слэш снимаем только у корня (`new URL('https://h').href` → `https://h/`),
// у пути его не трогаем: redirect_uri сравнивается без нормализации.
// (Реализация — `normalizeUrl` из `lib/securityHeaders.mjs`, см. выше.)

// redirect_uri, который портал отдаёт в authorize и token. Чистая функция —
// тест фиксирует точную строку, та же строка уходит Сарафану письмом.
export const buildRedirectUri = (serverUrl: string): string | null =>
  normalizeUrl(serverUrl.replace(/\/$/, '') + ESA_CALLBACK_PATH)

// ── Правило «какой адрес у ЕСА» — ОДНО место на портал ──────────────────────
//
// Причина (промт КАРМАНА #1311). Правило жило внутри `getEsaConfig` (значение
// из окружения `ESA_ISSUER_URL`, иначе запасной адрес из
// `lib/securityHeaders.mjs`), а копия правила была ещё и на странице каталога
// услуг (`app/(frontend)/services/page.tsx`): адрес ЕСА был ВПИСАН строкой.
//
// Что из этого следует. Страница каталога — единственное место на портале,
// где человек видит адрес ЕСА живьём (ссылка «список услуг открыт по адресу…»),
// и оно не шло за настройкой: стоило оператору задать `ESA_ISSUER_URL`, как
// кнопка входа и CSP поехали на новый адрес, а эта ссылка — на прежний. И
// наоборот: адрес в окружении меняется, а страница — нет. То есть ровно тот
// дефект, который правило и закрывало: «правка в одной копии — не правка, а
// расхождение».
//
// Значение читается по общему правилу портала (`lib/envValue.ts`): пустое или
// ПРОБЕЛЬНОЕ — «не задано» (берётся запасной адрес), а значение, которое не
// разбирается как http(s)-адрес, — «непригодно» (null: вызывающий решает сам).
//
// ⚠️ Само ВЫЧИСЛЕНИЕ адреса — одно место на портал
// (`lib/securityHeaders.mjs::esaIssuerUrl`, промт КАРМАНА #1338). Раньше
// выражение «значение из окружения → канонический адрес ЕСА» было написано
// дважды — здесь и в сборке (CSP `form-action`), — и копии разошлись в одном
// случае (значение задано, но не разбирается как адрес): рантайм отвечал
// «не настроено», сборка молча брала запасной адрес. Теперь обе половины
// берут адрес из одного места, а различие ответов названо явно.
export const esaIssuerUrl = (): string | null => esaIssuerUrlRule()

// ЕСА сконфигурирован = есть секрет. Иначе null: кнопка не рендерится, маршруты
// /api/auth/* отвечают 404, портал живёт без входа (graceful-degrade, MUST
// контракта). Читаем env на каждый вызов: прод — runtime standalone, не build-time.
// Имя секрета в prod-env — ESA_CLIENT_SECRET_PORTAL (так он выдан в комнату
// КАРМАНа; prod-env — источник истины, комната держит зеркало, #171).
export const getEsaConfig = (): EsaConfig | null => {
  const clientSecret = process.env[ESA_SECRET_NAME]
  if (!isEnvValueSet(clientSecret)) return null

  // Значения переменных окружения читаются по ОБЩЕМУ правилу портала
  // (`lib/envValue.ts::isEnvValueSet`): пустое или ПРОБЕЛЬНОЕ значение — «не
  // задано», и берётся значение по умолчанию. Так же читает окружение сервис
  // ЕСА (`esa/app/config.py::_env`) — то есть обе стороны границы решают
  // одинаково.
  //
  // Причина (промт КАРМАНА #1198). Прежде правило спрашивалось своими словами
  // (`process.env.X || <запасное>`), и копии расходились с каноном:
  //
  //   * `ESA_CLIENT_ID` из одних пробелов считался ЗАДАННЫМ — портал отдавал
  //     ЕСА client_id из пробелов, а ЕСА отвечал «unknown client_id»: вход
  //     был сломан, и причина была неочевидна;
  //   * `ESA_ISSUER_URL` и `ESA_REDIRECT_URI` из одних пробелов давали разбор
  //     пустого адреса — и вход ВЫКЛЮЧАЛСЯ молча («ЕСА не настроена»), вместо
  //     того чтобы взять значение по умолчанию.
  // Issuer — по общему правилу «какой адрес у ЕСА» (`esaIssuerUrl` выше):
  // значение из окружения, иначе запасной адрес из `lib/securityHeaders.mjs`.
  const issuer = esaIssuerUrl()
  if (!issuer) {
    return configBroken('ESA_ISSUER_URL не разбирается как http(s)-адрес')
  }

  const redirectRaw = process.env.ESA_REDIRECT_URI
  const redirectUri = isEnvValueSet(redirectRaw)
    ? normalizeUrl(redirectRaw.trim())
    : buildRedirectUri(configuredServerUrl())
  if (!redirectUri) {
    return configBroken(
      isEnvValueSet(redirectRaw)
        ? 'ESA_REDIRECT_URI не разбирается как http(s)-адрес'
        : 'NEXT_PUBLIC_SERVER_URL не задан или не разбирается как http(s)-адрес — redirect_uri собрать не из чего',
    )
  }

  const clientId = envValueOr(process.env.ESA_CLIENT_ID, ESA_CLIENT_ID_DEFAULT)

  return {
    issuer,
    clientId,
    clientSecret,
    redirectUri,
  }
}
