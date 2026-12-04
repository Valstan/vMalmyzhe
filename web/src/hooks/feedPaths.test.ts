import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { FEED_PATHS } from './feedPaths'

// Адреса ленты — ОДНО место на проект (промт КАРМАНА #875).
//
// Причина. Список адресов, по которым живёт лента, был написан ДВАЖДЫ:
// `hooks/revalidatePost.ts` и `hooks/revalidatePortal.ts` — копия копии, поля в
// поле. Промт КАРМАНА #789 закрыл ровно эту болезнь с другой стороны: тогда
// адреса перечислили явно, но перечислили в двух местах. Правка в одной копии
// не доезжала в другую — то есть тот же дефект («правка в одной копии — не
// правка, а расхождение») возвращался при первом же новом адресе.
//
// Правило: список адресов ленты живёт в `hooks/feedPaths.ts`, а хуки берут его
// оттуда. Сканеры в этом тесте следят, чтобы копия не вернулась.

// Признак, по которому первый сканер узнаёт второе перечисление: самый редкий
// адрес ленты — пагинация рубрики. Он есть только в этом списке.
const MARKER = "'/news/section/[slug]/page/[n]'"

const hooksDir = fileURLToPath(new URL('.', import.meta.url))

// Второй сканер — общий, на всё дерево `web/src` (промт КАРМАНА #1031).
//
// Почему он нужен. Первый сканер ловит копию списка, в которой напечатан
// самый редкий адрес. Но копия может быть и другой: в `hooks/revalidatePost.ts`
// строкой журнала была набрана копия БЕЗ этого адреса (потерялся
// `/news/section/[slug]/page/[n]`) — то есть копия была, а первый сканер её
// не видел и молчал.
//
// Поэтому признак копии теперь общий: перечисление адресов ленты внутри
// одного строкового литерала (кавычки или обратные) — это и есть копия
// правила. Живой список лежит в `hooks/feedPaths.ts`; в любом другом файле
// исходников его быть не должно.
//
// Что считается «перечислением». Строка делится на элементы (по пробелу,
// запятой, `;`, `|`), и элемент считается адресом ленты, если он СОВПАДАЕТ с
// адресом из списка. Совпадение, а не вхождение: иначе длинный адрес
// `/news/section/[slug]/page/[n]` засчитывал бы ещё и свой префикс
// `/news/section/[slug]`, и любой текст с упоминанием одного адреса попадал
// бы в список нарушителей. Один упомянутый адрес — не копия (так выглядит
// обычная ссылка в тексте), два и больше — перечисление.
const srcDir = fileURLToPath(new URL('..', import.meta.url))
const QUOTED = /'([^'\n]*)'|"([^"\n]*)"|`([^`\n]*)`/g
const ITEM_SPLIT = /[\s,;|]+/

const feedAddressesIn = (literal: string): number =>
  literal
    .split(ITEM_SPLIT)
    .filter(Boolean)
    .filter((item) => (FEED_PATHS as readonly string[]).includes(item)).length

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

const copiesOfFeedPaths = (): string[] => {
  const offenders: string[] = []
  for (const file of walk(srcDir)) {
    const rel = file.slice(srcDir.length)
    if (rel === 'hooks/feedPaths.ts') continue
    if (file.endsWith('.test.ts') || file.endsWith('.test.tsx')) continue
    const text = readFileSync(file, 'utf8')
    for (const match of text.matchAll(QUOTED)) {
      const literal = match[1] ?? match[2] ?? match[3] ?? ''
      if (feedAddressesIn(literal) >= 2) {
        offenders.push(rel)
        break
      }
    }
  }
  return offenders
}

describe('адреса ленты — одно место', () => {
  it('список полный: лента живёт по шести адресам', () => {
    expect([...FEED_PATHS]).toEqual([
      '/',
      '/news',
      '/news/[slug]',
      '/news/page/[n]',
      '/news/section/[slug]',
      '/news/section/[slug]/page/[n]',
    ])
  })

  it('список не перечислен второй раз в хуках', () => {
    const offenders: string[] = []
    for (const file of readdirSync(hooksDir)) {
      if (!file.endsWith('.ts')) continue
      if (file === 'feedPaths.ts' || file.endsWith('.test.ts')) continue
      const text = readFileSync(`${hooksDir}${file}`, 'utf8')
      if (text.includes(MARKER)) offenders.push(file)
    }
    expect(offenders).toEqual([])
  })

  it('адреса ленты не перечислены строкой нигде, кроме hooks/feedPaths.ts', () => {
    expect(copiesOfFeedPaths()).toEqual([])
  })

  it('сброс адресов ленты — в одном месте: цикл по списку не переписан', () => {
    // Причина (промт КАРМАНА #1240). Список адресов ленты жил в одном месте, а
    // СБРОС их кэша был написан дважды: в `hooks/revalidatePortal.ts` и в
    // `hooks/revalidatePost.ts` — копия копия (различалась только подпись в
    // строке журнала). Правка в одной копии не доезжала до другой — ровно тот
    // дефект («правка в одной копии — не правка, а расхождение»), который
    // проект закрывал для самого списка адресов (#875, #789).
    //
    // Признак копии — обход списка. Он должен быть ровно в одном файле.
    const offenders: string[] = []
    for (const file of walk(srcDir)) {
      const rel = file.slice(srcDir.length)
      if (rel === 'hooks/feedPaths.ts') continue
      if (file.endsWith('.test.ts') || file.endsWith('.test.tsx')) continue
      if (readFileSync(file, 'utf8').includes('of FEED_PATHS')) offenders.push(rel)
    }
    expect(offenders).toEqual([])
  })
})
