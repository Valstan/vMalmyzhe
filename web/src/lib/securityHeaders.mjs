// ── Общий источник без зависимостей: origin ЕСА + сборка CSP/заголовков ──
//
// Этот файл — plain ESM без единой зависимости, поэтому его импортируют оба мира:
//   - `next.config.js` (Node не умеет TS, а Next 16 не грузит next.config.ts
//     с импортами: компилятор отдаёт CJS `exports` в ESM-скоуп);
//   - `lib/auth/esa.ts` и `lib/securityHeaders.ts` (тонкие TS-обёртки ниже).
//
// Правило одного экземпляра (G311): origin ЕСА для CSP `form-action` и для
// рантайма — одна константа здесь. Два места, не импортирующие друг друга,
// однажды разойдутся — поэтому оба импортируют отсюда.
//
// Правило «адрес → канонический вид» вынесено в `lib/address.mjs`: тем же
// правилом проверяется адрес САЙТА (`lib/site.ts`) и issuer клиента ЕСА, а
// «одно место» должно быть одно (промт КАРМАНА #1218). Здесь — только
// переэкспорт, чтобы существующие импорты не разъехались.
//
// Правило «значение переменной окружения задано?» — тоже одно место:
// `lib/envRule.mjs` (plain ESM, тем же приёмом: реализация там, а
// TypeScript-фасад — `lib/envValue.ts`). Прежде здесь стояла копия
// (`env.ESA_ISSUER_URL || ESA_ISSUER_DEFAULT`), которая считала ПРОБЕЛЬНОЕ
// значение заданным — то есть решала «настроен ли issuer» иначе, чем рантайм.

import { envValueOr } from './envRule.mjs'
import { normalizeUrl } from './address.mjs'

// Issuer ЕСА — вход.вмалмыже.рф. В коде только punycode (G133).
export const ESA_ISSUER_DEFAULT = 'https://xn--b1ae3a1a.xn--80adkdyec4j.xn--p1ai'

// Правило «адрес → канонический вид» живёт в `lib/address.mjs` — один
// экземпляр на портал: тем же правилом проверяется и адрес сайта
// (`lib/site.ts`), и issuer клиента ЕСА (`lib/auth/esa.ts`).

// Правило «какой адрес у ЕСА» — ОДНО место на портал.
//
// Причина (промт КАРМАНА #1338). Правило было написано ДВАЖДЫ:
//
//   * `lib/securityHeaders.mjs::esaOriginForCsp` — мир СБОРКИ (CSP
//     `form-action`, `next.config.js`);
//   * `lib/auth/esa.ts::esaIssuerUrl` — мир РАНТАЙМА (конфиг клиента ЕСА).
//
// Копии разошлись в ОДНОМ случае — когда переменная окружения задана, но не
// разбирается как http(s)-адрес:
//
//   * рантайм отвечал «не настроено» (null → вход выключен, строка в журнале —
//     промт КАРМАНА #1295);
//   * сборка молча брала ЗАПАСНОЙ адрес.
//
// То есть одно и то же правило давало два ответа, и правка в одной копии не
// доезжала до другой — ровно тот дефект («правка в одной копии — не правка, а
// расхождение»), который проект закрывает для адресов ленты (#875),
// постраничного сбора (#911), чтения баннеров (#963) и адресов новости и
// рубрики (#1282).
//
// Теперь вычисление адреса — здесь, а обе половины берут его отсюда. Ответы
// при этом РАЗНЫЕ (см. `esaOriginForCsp`), и это РЕШЕНИЕ, а не случайность:
// сборка не должна падать из-за опечатки в prod-env, а рантайм — должен
// говорить «вход не настроен» (иначе «опечатались» и «вход сломался»
// неразличимы).
//
// @param {{ ESA_ISSUER_URL?: string }} [env]
// @returns {string | null} канонический адрес ЕСА либо null («непригодно»)
export const esaIssuerUrl = (env = { ESA_ISSUER_URL: process.env.ESA_ISSUER_URL }) =>
  normalizeUrl(envValueOr(env.ESA_ISSUER_URL, ESA_ISSUER_DEFAULT))

/** @param {{ ESA_ISSUER_URL?: string }} [env] */
export const esaOriginForCsp = (env = { ESA_ISSUER_URL: process.env.ESA_ISSUER_URL }) => {
  // Адрес берётся тем же правилом, что и в рантайме (`esaIssuerUrl` выше).
  // Значение, которое не разбирается как http(s)-адрес, — «непригодно»:
  // сборка на этом не падает (опечатка в prod-env не должна останавливать
  // сборку сайта), и form-action разрешает уход на ЗАПАСНОЙ адрес — тот, на
  // который портал сходит по умолчанию. Рантайм на том же значении выключает
  // вход: там «непригодно» означает «вход не настроен», и это — с громкой
  // строкой в журнале (lib/auth/esa.ts::configBroken).
  const issuer = esaIssuerUrl(env) ?? ESA_ISSUER_DEFAULT
  return new URL(issuer).origin
}

export const buildContentSecurityPolicy = (esaOrigin) =>
  [
    // Кто вправе вставить нас в iframe: только мы сами (live preview админки).
    "frame-ancestors 'self'",
    // Куда вправе уйти форма и редирект после неё: мы и выход через ЕСА.
    `form-action 'self' ${esaOrigin}`,
    // <base href> подменять нельзя: с ним относительные пути уводятся куда угодно.
    "base-uri 'self'",
  ].join('; ')

/** @param {{ ESA_ISSUER_URL?: string }} [env] */
export const buildSecurityHeaders = (env = { ESA_ISSUER_URL: process.env.ESA_ISSUER_URL }) => [
  // Без includeSubDomains: поддомены вмалмыже.рф — чужие проекты кластера,
  // включать им HSTS с нашего apex — не наше решение.
  { key: 'Strict-Transport-Security', value: 'max-age=31536000' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
  { key: 'Content-Security-Policy', value: buildContentSecurityPolicy(esaOriginForCsp(env)) },
]
