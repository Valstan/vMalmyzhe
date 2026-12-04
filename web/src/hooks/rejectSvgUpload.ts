import type { CollectionBeforeChangeHook } from 'payload'
import { ValidationError } from 'payload'

import { isSvgImageType } from '../lib/mediaTypes'

// SVG не храним — и на загрузке в коллекцию Media (промт КАРМАНА #1149).
//
// Причина. Правило «SVG не храним» держала только граница доставки
// (`lib/ingest.ts::imageExtensionFor`). А в админке файл грузится напрямую в
// коллекцию Media, и `upload.mimeTypes: ['image/*']` SVG пропускает: Payload
// проверяет allow-list префиксом, а «image/svg+xml» начинается с «image/».
// То есть на наш домен мог попасть SVG — документ со скриптами.
//
// Тип в `data.mimeType` — ОПРЕДЕЛЁННЫЙ по содержимому файла: Payload проверяет
// файл до хука и подставляет определённый тип. Поэтому переименованный в
// «.png» SVG отсекается тоже.
//
// Проверяем только когда в операции есть НОВЫЙ файл: правка подписи к уже
// загруженной картинке (в том числе к старой SVG-картинке) должна работать.
export const rejectSvgUpload: CollectionBeforeChangeHook = ({ data, req }) => {
  if (!req.file) return data
  const mime = (data as { mimeType?: unknown } | undefined)?.mimeType
  if (typeof mime !== 'string' || !isSvgImageType(mime)) return data
  throw new ValidationError({
    errors: [{ message: 'SVG не храним: это документ со скриптами.', path: 'file' }],
  })
}
