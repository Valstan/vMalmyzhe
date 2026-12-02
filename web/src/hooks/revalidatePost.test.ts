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
  safeRevalidatePath: vi.fn(),
}))

vi.mock('../lib/safeRevalidate', () => ({ safeRevalidatePath }))

import { revalidatePost } from './revalidatePost'

const payload = { logger: { info: () => {} } }

const call = () =>
  revalidatePost({
    doc: {},
    req: { payload, context: {} },
  } as never)

describe('сброс ISR-кэша после правки новости', () => {
  beforeEach(() => {
    safeRevalidatePath.mockClear()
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
})
