import { beforeEach, describe, expect, it, vi } from 'vitest'

// Правка новости должна сбрасывать ISR-кэш ВСЕХ страниц, где эта новость
// видна (промт КАРМАНА #789).
//
// Причина. `revalidatePost` сбрасывал `/news`, `/news/[slug]` и `/`. Но лента
// имеет ещё три адреса: `/news/page/[n]` (страницы пагинации),
// `/news/section/[slug]` (страница рубрики) и `/news/section/[slug]/page/[n]`
// (страницы пагинации рубрики). Ни один из них не сбрасывался: новая новость
// появлялась на первой странице сразу, а на второй и на странице рубрики —
// только после истечения `revalidate = 60`. То есть портал показывал разное
// содержимое по разным адресам одной и той же ленты — «правило одно, а поведение
// разное».

const { safeRevalidatePath } = vi.hoisted(() => ({
  // Помощник сообщает результат сброса (промт КАРМАНА #1282): true — сброс
  // прошёл. По умолчанию — «прошёл», чтобы проверки ниже смотрели на поведение
  // сброса, а не на отказ.
  safeRevalidatePath: vi.fn((_path: string, _type?: 'layout' | 'page') => true),
}))

vi.mock('../lib/safeRevalidate', () => ({ safeRevalidatePath }))

import { revalidatePost } from './revalidatePost'
import { FEED_PATHS } from './feedPaths'

const info = vi.fn()
const payload = { logger: { info } }

const call = () =>
  revalidatePost({
    doc: {},
    req: { payload, context: {} },
  } as never)

describe('сброс ISR-кэша после правки новости', () => {
  beforeEach(() => {
    safeRevalidatePath.mockClear()
    info.mockClear()
  })

  it('сбрасываются страницы пагинации ленты и страницы рубрик', () => {
    call()

    const paths = safeRevalidatePath.mock.calls.map((callArgs) => callArgs[0])
    expect(paths).toContain('/news')
    expect(paths).toContain('/news/[slug]')
    expect(paths).toContain('/news/page/[n]')
    expect(paths).toContain('/news/section/[slug]')
    expect(paths).toContain('/news/section/[slug]/page/[n]')
  })

  it('строка журнала перечисляет все адреса ленты — копии списка в ней нет', () => {
    // Причина (промт КАРМАНА #1031). Список адресов — ОДНО место
    // (hooks/feedPaths.ts), и hooks/revalidatePortal.ts уже собирает строку
    // журнала из него. А здесь осталась копия списка, написанная руками, — и
    // она УЖЕ разошлась с правилом: адресов в правиле шесть, а в строке
    // журнала пять (потерялся `/news/section/[slug]/page/[n]`).
    //
    // Само по себе это строка журнала, но по ней видно, что именно сбросилось.
    // Разошлись копии — разойдётся и поведение: тот же класс, что закрывали
    // в промте КАРМАНА #875 для revalidatePortal.ts («правка в одной копии не
    // доезжала в другую»). Теперь строка строится из FEED_PATHS — отстать от
    // правила она уже не может.
    call()

    const message = info.mock.calls.map((args) => String(args[0])).join('\n')
    for (const path of FEED_PATHS) expect(message).toContain(path)
  })
})
