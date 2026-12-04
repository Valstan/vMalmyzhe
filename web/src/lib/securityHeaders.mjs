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

/** @param {{ ESA_ISSUER_URL?: string }} [env] */
export const esaOriginForCsp = (env = { ESA_ISSUER_URL: process.env.ESA_ISSUER_URL }) => {
  // Значение переменной окружения спрашивается по ОБЩЕМУ правилу портала
  // (`lib/envRule.mjs`): пробельное — «не задано». Прежде здесь стояла копия
  // правила (`env.ESA_ISSUER_URL || ESA_ISSUER_DEFAULT`), и разъезжалась с
  // рантаймом: рантайм пробельный адрес считал «не заданным», а сборка —
  // «заданным» (промт КАРМАНА #1218).
  const issuer = normalizeUrl(envValueOr(env.ESA_ISSUER_URL, ESA_ISSUER_DEFAULT)) ?? ESA_ISSUER_DEFAULT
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
