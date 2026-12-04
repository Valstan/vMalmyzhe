// Адрес из окружения — привести к каноническому виду или признать непригодным.
//
// Почему отдельный plain-ESM-модуль (без единой зависимости), а не TypeScript.
//
// Правило нужно трём мирам:
//   * TypeScript-код портала (`lib/site.ts` — адрес сайта,
//     `lib/auth/esa.ts` — issuer и redirect_uri клиента ЕСА);
//   * `lib/securityHeaders.mjs` (origin ЕСА для CSP `form-action`);
//   * `next.config.js` (Next 16 не грузит `next.config.ts` с импортами).
//
// Тот же приём, что у правил окружения (`lib/envValue.mjs` + фасад
// `lib/envValue.ts`) и у origin ЕСА (`lib/securityHeaders.mjs` + переэкспорт
// в `lib/auth/esa.ts`): реализация — в plain ESM, TS-обёртки — тонкие.
//
// Правило одно: адрес — это http(s)-адрес без query и fragment. Всё прочее —
// «не адрес» (null), и вызывающий решает, что с этим делать.

/**
 * Привести адрес к каноническому виду — или null, если это не адрес.
 *
 * Что делает:
 *   * WHATWG URL Node каноникализирует хост в punycode и приводит регистр, так
 *     что «https://вмалмыже.рф» и «https://xn--80adkdyec4j.xn--p1ai» дают одну
 *     строку;
 *   * хвостовой слэш снимается только у корня (`new URL('https://h').href` →
 *     `https://h/`), у пути он не трогается: redirect_uri сравнивается без
 *     нормализации;
 *   * query и fragment отбрасываются (адрес с ними — не адрес страницы).
 *
 * ⚠️ Схема — только http/https (промт КАРМАНА #1218). Разбор URL принимает
 * ЛЮБУЮ схему, а `origin` у не-http-схем — строка «null». То есть прежде
 * `normalizeUrl('javascript:alert(1)')` возвращало «nullalert(1)» — не адрес,
 * но строка, которая выглядит как адрес и потому проходила дальше как
 * «настроенный issuer». На таком значении `esaOriginForCsp` падал с
 * `new URL(issuer).origin` — то есть СБОРКА сайта ронялась из-за опечатки в
 * переменной окружения.
 *
 * @param {string | undefined | null} raw значение извне (окружения или формы)
 * @returns {string | null} канонический адрес либо null
 */
export const normalizeUrl = (raw) => {
  try {
    const u = new URL(raw)
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null
    if (u.search || u.hash) return null
    return u.pathname === '/' ? u.origin : u.origin + u.pathname
  } catch {
    return null
  }
}
