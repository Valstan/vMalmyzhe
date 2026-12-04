import type { Metadata } from 'next'

import { findPosts } from '../../../lib/portal'
import { firstParam, type SearchParams } from '../../../lib/searchParams'
import { sliceByCodePoints } from '../../../lib/text'
import { PostList } from '../components/PostList'

// Поиск по новостям (#035, M1-минимум): GET-форма, совпадение по заголовку и
// legacy-рубрике. Страница динамическая (searchParams), в кэш ISR не попадает.
export const dynamic = 'force-dynamic'

export const metadata: Metadata = {
  title: 'Поиск',
  robots: { index: false },
}

/**
 * Сколько совпадений показываем за раз.
 *
 * Поиск — единственное место на сайте, где выдача по определению может быть
 * больше любого разумного числа (слово «Малмыж» есть в половине новостей), и
 * пагинации по поиску у нас нет: страница под `searchParams`, то есть динамическая.
 * Поэтому выдача ограничена — но ограничение ЗАМЕТНОЕ, а не молчаливое (см. ниже).
 *
 * ⚠️ Правило «молчаливого обрезания быть не должно» (lib/pagination.ts, промт
 * КАРМАНА #911) до этого места не доезжало по существу: страница писала
 * «Найдено: 137» — по ПОЛНОМУ числу совпадений — и показывала первые 50, без
 * единого слова об обрезании. Тот же класс, что закрыт для рубрик (#928),
 * баннеров (#963) и скана дублей (#1160): «первые N» выдавалось за «всё, что
 * нашлось». Теперь страница говорит честно: сколько нашлось и сколько показано.
 */
const SEARCH_LIMIT = 50

type Args = { searchParams: Promise<SearchParams> }

export default async function SearchPage({ searchParams }: Args) {
  const sp = await searchParams
  // Параметр может прийти МАССИВОМ (повторяющийся ключ в адресе) — читаем
  // первый: правило одно на проект (lib/searchParams.ts, промт КАРМАНА #467).
  const q = firstParam(sp.q)
  // Потолок длины запроса — по code point'ам (одно правило среза, lib/text.ts):
  // String.slice резал бы эмодзи пополам, и в базу ушёл бы битый символ.
  const query = sliceByCodePoints((q ?? '').trim(), 100)
  const { docs, totalDocs, failed } = query
    ? await findPosts({ q: query, limit: SEARCH_LIMIT })
    : { docs: [], totalDocs: 0, failed: false }

  // Что показано на самом деле: выдача обрезана потолком, если совпадений
  // больше. Число «показаны первые N» — честное дополнение к «Найдено: N».
  const truncated = totalDocs > docs.length

  return (
    <section>
      <h1>Поиск</h1>
      <form className="search-form" action="/search" method="get">
        <input
          type="search"
          name="q"
          defaultValue={query}
          placeholder="Что ищем в новостях?"
          aria-label="Поисковый запрос"
          maxLength={100}
        />
        <button type="submit">Найти</button>
      </form>
      {query ? (
        <>
          <p className="muted">
            {failed
              ? // Сбой чтения — не «ничего не нашлось»: раньше мягкая деградация
                // ленты давала пустой список, и человек читал «ничего не
                // нашлось» при живой базе (промт КАРМАНА #789).
                'Поиск сейчас недоступен — попробуйте позже.'
              : totalDocs > 0
                ? `Найдено: ${totalDocs}${truncated ? ` (показаны первые ${docs.length})` : ''}`
                : 'Ничего не нашлось. Попробуйте иначе.'}
          </p>
          {/* Пустой список НЕ рендерим: у PostList свой текст пустой ленты
              («Пока нет новостей.»), и рядом с «Ничего не нашлось» он читался
              бы как противоречие — два взаимоисключающих текста об одном
              состоянии. */}
          {!failed && docs.length > 0 ? <PostList posts={docs} heading="h2" /> : null}
        </>
      ) : null}
    </section>
  )
}
