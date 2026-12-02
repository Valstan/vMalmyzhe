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
// оттуда. Сканер в этом тесте следит, чтобы копия не вернулась.

// Признак, по которому сканер узнаёт второе перечисление: самый редкий адрес
// ленты — пагинация рубрики. Он есть только в этом списке.
const MARKER = "'/news/section/[slug]/page/[n]'"

const hooksDir = fileURLToPath(new URL('.', import.meta.url))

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
})
