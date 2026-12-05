import { beforeEach, describe, expect, it, vi } from 'vitest'

// Правка рубрики или баннера меняет ленту и страницы рубрик — значит, сбрасывает
// их ISR-кэш (промт КАРМАНА #789).
//
// Причина. `revalidatePortal` сбрасывал `/` (страница) и `/news` «layout».
// Страницы пагинации (`/news/page/[n]`) и страницы рубрик
// (`/news/section/[slug]`, `/news/section/[slug]/page/[n]`) не сбрасывались
// ничем: маршрута с layout'ом по адресу `/news` в проекте нет (layout'ы —
// `(frontend)/layout.tsx` и `(payload)/layout.tsx`), а перечисления страниц не
// было. Итог: переименованная рубрика или снятый баннер жили в кэше минуту,
// пока не истекал `revalidate = 60`.

const { safeRevalidatePath } = vi.hoisted(() => ({
  // Помощник сообщает результат сброса (промт КАРМАНА #1282): true — сброс
  // прошёл. По умолчанию — «прошёл», чтобы проверка ниже смотрела на набор
  // адресов, а не на отказ.
  safeRevalidatePath: vi.fn((_path: string, _type?: 'layout' | 'page') => true),
}))

vi.mock('../lib/safeRevalidate', () => ({ safeRevalidatePath }))

import { revalidatePortal } from './revalidatePortal'

const payload = { logger: { info: () => {} } }

const call = () =>
  revalidatePortal({
    doc: {},
    req: { payload, context: {} },
  } as never)

describe('сброс ISR-кэша после правки рубрики или баннера', () => {
  beforeEach(() => {
    safeRevalidatePath.mockClear()
  })

  it('сбрасываются главная, лента, страницы пагинации и страницы рубрик', () => {
    call()

    const paths = safeRevalidatePath.mock.calls.map((callArgs) => callArgs[0])
    expect(paths).toContain('/')
    expect(paths).toContain('/news')
    expect(paths).toContain('/news/page/[n]')
    expect(paths).toContain('/news/section/[slug]')
    expect(paths).toContain('/news/section/[slug]/page/[n]')
  })
})
