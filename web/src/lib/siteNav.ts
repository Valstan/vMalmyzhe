import { safeHref } from './redirectTarget'

// Пункты меню сайта — ОДНО правило на портал.
//
// Откуда берутся: глобал «Шапка сайта» (`globals/SiteHeader.ts`), поле «nav» —
// массив, у каждого пункта подпись и адрес, введённые редактором. Правило одно
// на проект, а не по месту:
//
//   * пункт без подписи или без адреса не показывается (так было и раньше);
//   * пункт с НЕПРИГОДНЫМ адресом не показывается тоже (промт КАРМАНА #1115).
//     Адрес уходит в `href` как есть, то есть 'javascript:…' исполнился бы на
//     нашем домене, а '//чужой.дом' уводил бы человека с сайта. Проверка
//     стояла только на границе доставки из ВК (`lib/ingest.ts::isHttpUrl`) —
//     то есть в базу попадало всё, что ввёл редактор.
//
// Сам адрес проверяет общее правило портала (`lib/redirectTarget.ts::safeHref`).

export type NavItem = { label: string; href: string }

/**
 * Пункты меню из глобала «Шапка сайта» — с пригодным адресом.
 *
 * Отброшенный пункт — **не молча**: в журнал уходит строка (иначе «мой пункт
 * из меню пропал» — это загадка без следа; тот же принцип, что в
 * `lib/withRetry.ts::degraded`).
 *
 * @param raw значение поля `nav` из глобала (может быть чем угодно)
 */
export const siteNavItems = (raw: unknown): NavItem[] => {
  if (!Array.isArray(raw)) return []
  const items: NavItem[] = []
  for (const entry of raw) {
    const item = (entry ?? {}) as { label?: unknown; href?: unknown }
    const label = String(item.label ?? '')
    const href = safeHref(String(item.href ?? ''))
    if (!label) continue
    if (!href) {
      console.warn('[siteNav] пункт меню с непригодным адресом не показан:', {
        label,
        href: String(item.href ?? ''),
      })
      continue
    }
    items.push({ label, href })
  }
  return items
}
