import { SITE_URL } from './site'

// Адрес новости, рубрики и статической страницы — ОДНО место на портал
// (промт КАРМАНА #1282).
//
// Причина. Правило «как выглядит адрес новости и рубрики» было написано руками
// в десяти местах:
//
//   * `app/(frontend)/components/PostList.tsx` — четыре (ссылка на картинку,
//     ссылка на заголовок, рубрика в строке карточки, рубрика в чипах);
//   * `app/(frontend)/_views/PostView.tsx` — две (canonical и `mainEntityOfPage`
//     в JSON-LD);
//   * `app/(frontend)/_views/NewsView.tsx` — база адресов пагинации;
//   * `app/(frontend)/news/section/[slug]/page.tsx` — canonical рубрики;
//   * `app/sitemap.ts`, `app/llms.txt/route.ts` (две), `app/rss.xml/route.ts`.
//
// Копии разошлись: где-то `section.slug ?? ''`, где-то `section.slug` без
// запаса, где-то абсолютный адрес, где-то относительный. Правка в одной копии
// не доезжала до другой — тот же дефект («правка в одной копии — не правка, а
// расхождение»), который проект закрывает для адресов ленты (#875),
// постраничного сбора (#911) и сброса ISR-кэша (#1240).
//
// Теперь правило одно — здесь, а потребители берут его оттуда. Сканер копий —
// в `postPaths.test.ts`.
//
// Строки адресов прежние: slug кодируется через `encodeURIComponent` (кириллица
// и пробелы), а пустой slug даёт пустой хвост — как и раньше.

/** Адрес новости — путь от корня. */
export const postPath = (slug?: string | null): string =>
  `/news/${encodeURIComponent(slug ?? '')}`

/** Адрес рубрики — путь от корня. */
export const sectionPath = (slug?: string | null): string =>
  `/news/section/${encodeURIComponent(slug ?? '')}`

/** Адрес статической страницы — путь от корня (внутри модуля: наружу — `pageUrl`). */
const pagePath = (slug?: string | null): string =>
  `/pages/${encodeURIComponent(slug ?? '')}`

/** Адрес новости — абсолютный (машинные каналы: RSS, llms.txt, карта сайта). */
export const postUrl = (slug?: string | null): string => `${SITE_URL}${postPath(slug)}`

/** Адрес рубрики — абсолютный. */
export const sectionUrl = (slug?: string | null): string => `${SITE_URL}${sectionPath(slug)}`

/** Адрес статической страницы — абсолютный. */
export const pageUrl = (slug?: string | null): string => `${SITE_URL}${pagePath(slug)}`
