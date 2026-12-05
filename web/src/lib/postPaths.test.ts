import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import {
  feedPagePath,
  pageUrl,
  postPath,
  postUrl,
  sectionFeedPagePath,
  sectionPath,
  sectionUrl,
} from './postPaths'

// Адрес новости и адрес рубрики — ОДНО место на портал (промт КАРМАНА #1282).
//
// Причина. Правило «как выглядит адрес новости и рубрики» было написано руками
// в десяти местах: `app/(frontend)/components/PostList.tsx` (четыре — ссылка на
// картинку, ссылка на заголовок, ссылка на рубрику в строке карточки и та же
// рубрика в чипах), `app/(frontend)/_views/PostView.tsx` (две — canonical и
// `mainEntityOfPage` в JSON-LD), `app/(frontend)/_views/NewsView.tsx`,
// `app/(frontend)/news/section/[slug]/page.tsx`, `app/sitemap.ts`,
// `app/llms.txt/route.ts` (две) и `app/rss.xml/route.ts`.
//
// Копии разошлись: где-то `section.slug ?? ''`, где-то `section.slug` без
// запаса, где-то абсолютный адрес, где-то относительный. Правка в одной копии
// не доезжала до другой — тот же дефект («правка в одной копии — не правка, а
// расхождение»), который проект закрывает для адресов ленты (#875),
// постраничного сбора (#911) и сброса ISR-кэша (#1240).
//
// Правило теперь одно — здесь. Строки адресов не меняются: проверка ниже
// фиксирует их по конкретным значениям (в том числе кириллическим, где важно
// `encodeURIComponent`).

const srcDir = fileURLToPath(new URL('..', import.meta.url))

const walk = (dir: string): string[] => {
  const found: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.')) continue
    const full = `${dir}${entry.name}`
    if (entry.isDirectory()) found.push(...walk(`${full}/`))
    else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) found.push(full)
  }
  return found
}

describe('адрес новости и рубрики — одно место', () => {
  it('адрес новости — как прежде', () => {
    expect(postPath('otkrytie-umnoy-ploshchadki')).toBe('/news/otkrytie-umnoy-ploshchadki')
    expect(postPath('новость')).toBe('/news/%D0%BD%D0%BE%D0%B2%D0%BE%D1%81%D1%82%D1%8C')
    expect(postPath(null)).toBe('/news/')
    expect(postPath(undefined)).toBe('/news/')
  })

  it('адрес рубрики — как прежде', () => {
    expect(sectionPath('afisha')).toBe('/news/section/afisha')
    expect(sectionPath('жилой дом')).toBe(
      '/news/section/%D0%B6%D0%B8%D0%BB%D0%BE%D0%B9%20%D0%B4%D0%BE%D0%BC',
    )
    expect(sectionPath(null)).toBe('/news/section/')
  })

  it('адрес статической страницы — как прежде', () => {
    expect(pageUrl('o-proekte')).toMatch(/^https?:\/\/.+\/pages\/o-proekte$/)
    expect(pageUrl(null)).toMatch(/^https?:\/\/.+\/pages\/$/)
  })

  it('абсолютный адрес — сайт + путь', () => {
    expect(postUrl('a')).toMatch(/^https?:\/\/.+\/news\/a$/)
    expect(sectionUrl('b')).toMatch(/^https?:\/\/.+\/news\/section\/b$/)
  })

  it('адрес страницы пагинации — как прежде', () => {
    // Причина (промт КАРМАНА #1311). Адрес страницы пагинации собирался руками
    // в трёх местах (карточки ленты, канонический адрес страницы ленты,
    // канонический адрес страницы рубрики) — копия копии, которая разъехалась
    // бы с правилом ровно так же, как адреса новости и рубрики (#1282).
    expect(feedPagePath(2)).toBe('/news/page/2')
    expect(feedPagePath(17)).toBe('/news/page/17')
    expect(sectionFeedPagePath('novosti', 3)).toBe('/news/section/novosti/page/3')
    // Кириллический slug — тем же кодированием, что и адрес рубрики.
    expect(sectionFeedPagePath('жилой дом', 2)).toBe(
      '/news/section/%D0%B6%D0%B8%D0%BB%D0%BE%D0%B9%20%D0%B4%D0%BE%D0%BC/page/2',
    )
  })

  it('правило не переписано руками ещё где-то', () => {
    // Сканер копий. Признак копии — файл, где адрес новости, рубрики или
    // статической страницы собирается ВРУЧНУЮ. Живое правило живёт в
    // `lib/postPaths.ts`; в любом другом файле исходников собирать такой адрес
    // нельзя.
    //
    // Комментарии не в счёт: упоминание адреса в комментарии копией правила
    // не является.
    //
    // ⚠️ Признак — ДВА, а не один (промт КАРМАНА #1295). Прежний сканер искал
    // только `encodeURIComponent` + `/news` — и потому НЕ ВИДЕЛ копии:
    //   * рукописный адрес рубрики ('/news/section/afisha') — без
    //     `encodeURIComponent`, то есть под условие не попадал; он жил в
    //     запасном меню шапки и в подвале;
    //   * рукописный адрес статической страницы ('/pages/${…}') — с
    //     `encodeURIComponent`, но без '/news'.
    // То есть копии правила были на месте, а сканер молчал: «сканер молчит» —
    // не «копий нет».
    const offenders: string[] = []
    for (const file of walk(srcDir)) {
      const rel = file.slice(srcDir.length)
      if (rel === 'lib/postPaths.ts') continue
      if (file.endsWith('.test.ts') || file.endsWith('.test.tsx')) continue
      const code = readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => {
          const trimmed = line.trim()
          return !trimmed.startsWith('//') && !trimmed.startsWith('*') && !trimmed.startsWith('/*')
        })
        .join('\n')
      // Адрес, собираемый руками: кодирование slug'а рядом с префиксом.
      const built =
        code.includes('encodeURIComponent') && (code.includes('/news') || code.includes('/pages'))
      // Готовый адрес, вписанный строкой. Шаблон маршрута ('/pages/[slug]')
      // — не адрес страницы, а маска для сброса кэша: его не считаем.
      const literals = code.match(/['"`]\/(news\/section|pages)\/[^'"`]*['"`]/g) ?? []
      const hardcoded = literals.some((literal) => !literal.includes('['))
      // Адрес страницы пагинации, собранный руками (промт КАРМАНА #1311):
      // '/page/' рядом с адресом ленты. Маска маршрута ('/news/page/[n]') —
      // не адрес, а шаблон для сброса кэша: его не считаем (как '/pages/[slug]'
      // выше).
      const handWrittenPage = code
        .split('\n')
        .some((line) => line.includes('/page/') && !line.includes('['))
      if (built || hardcoded || handWrittenPage) offenders.push(rel)
    }
    expect(offenders).toEqual([])
  })
})
