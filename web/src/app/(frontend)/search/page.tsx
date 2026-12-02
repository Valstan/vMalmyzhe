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
    ? await findPosts({ q: query, limit: 50 })
    : { docs: [], totalDocs: 0, failed: false }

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
                ? `Найдено: ${totalDocs}`
                : 'Ничего не нашлось. Попробуйте иначе.'}
          </p>
          {!failed ? <PostList posts={docs} heading="h2" /> : null}
        </>
      ) : null}
    </section>
  )
}
