import { afterEach, describe, expect, it, vi } from 'vitest'

import { gatewayKey, publishKey } from './ingestKeys'

// Секреты конвейера доставки — ОДНО место на портал (промт КАРМАНА #1134).
//
// Проверка — правило «значение задано» для обоих ключей.
//
// Причина. В маршруте доставки правило спрашивалось своими словами («значение
// есть»), а канон проекта (`lib/envValue.ts::isEnvValueSet`) — пустое или
// ПРОБЕЛЬНОЕ значение «не задано». Пробелы в переменной — обычное дело в
// prod-env: переменная объявлена, а значения в ней нет.

describe('секреты конвейера доставки', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('заданное значение берётся как есть', () => {
    vi.stubEnv('GATEWAY_KEY_VMALMYZHE', 'delivery-key')
    vi.stubEnv('INGEST_PUBLISH_KEY', 'publish-key')

    expect(gatewayKey()).toBe('delivery-key')
    expect(publishKey()).toBe('publish-key')
  })

  it('пустое значение — «не задано»', () => {
    vi.stubEnv('GATEWAY_KEY_VMALMYZHE', '')
    vi.stubEnv('INGEST_PUBLISH_KEY', '')

    expect(gatewayKey()).toBeUndefined()
    expect(publishKey()).toBeUndefined()
  })

  it('пробельное значение — «не задано»', () => {
    // Канон проекта: пустое или пробельное значение — «не задано». Пробельный
    // ключ доставки считался настроенным, и маршрут отвечал 401 («нет ключа»)
    // вместо 503 («доставка не настроена»).
    vi.stubEnv('GATEWAY_KEY_VMALMYZHE', '   ')
    vi.stubEnv('INGEST_PUBLISH_KEY', '   ')

    expect(gatewayKey()).toBeUndefined()
    expect(publishKey()).toBeUndefined()
  })

  it('незаданная переменная — «не задано»', () => {
    vi.stubEnv('GATEWAY_KEY_VMALMYZHE', undefined)
    vi.stubEnv('INGEST_PUBLISH_KEY', undefined)

    expect(gatewayKey()).toBeUndefined()
    expect(publishKey()).toBeUndefined()
  })

  it('значение не обрезается: ключ сравнивается байт в байт', () => {
    // Обрезка сломала бы живой конвейер доставки: настоящий ключ с пробелами
    // по краям перестал бы совпадать.
    vi.stubEnv('GATEWAY_KEY_VMALMYZHE', ' key ')
    vi.stubEnv('INGEST_PUBLISH_KEY', ' key ')

    expect(gatewayKey()).toBe(' key ')
    expect(publishKey()).toBe(' key ')
  })
})
