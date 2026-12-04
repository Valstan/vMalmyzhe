import { describe, expect, it } from 'vitest'

import { rejectSvgUpload } from './rejectSvgUpload'

// SVG не храним — на загрузке в коллекцию Media (промт КАРМАНА #1149).
//
// Причина. Правило «SVG не храним» держала только граница доставки. В админке
// файл грузится прямо в коллекцию Media, и `upload.mimeTypes: ['image/*']`
// SVG пропускает (Payload проверяет allow-list префиксом, а «image/svg+xml»
// начинается с «image/»). То есть на наш домен мог попасть SVG — документ со
// скриптами.
//
// Тип, который видит хук, — ОПРЕДЕЛЁННЫЙ по содержимому файла (Payload
// проверяет файл до хука), поэтому переименованный в «.png» SVG виден здесь
// как SVG.

type Args = {
  data: { mimeType?: string }
  req: { file?: unknown }
}

const call = (args: Args) =>
  (rejectSvgUpload as unknown as (a: Args) => unknown)(args)

describe('загрузка в Media: SVG не храним', () => {
  it('SVG-файл — отказ', () => {
    expect(() => call({ data: { mimeType: 'image/svg+xml' }, req: { file: {} } })).toThrow()
  })

  it('обычная картинка — пропускаем', () => {
    const data = { mimeType: 'image/jpeg' }
    expect(call({ data, req: { file: {} } })).toBe(data)
  })

  it('правка без нового файла — не мешаем (старую картинку править можно)', () => {
    const data = { mimeType: 'image/svg+xml' }
    expect(call({ data, req: {} })).toBe(data)
  })

  it('тип не известен — пропускаем (не ломаем обычную загрузку)', () => {
    const data = {}
    expect(call({ data, req: { file: {} } })).toBe(data)
  })
})
