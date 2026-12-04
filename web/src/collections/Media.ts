import type { CollectionConfig } from 'payload'

import path from 'path'
import { fileURLToPath } from 'url'

import { adminOrEditor } from '../access/adminOrEditor'
import { anyone } from '../access/anyone'
import { rejectSvgUpload } from '../hooks/rejectSvgUpload'
import { envValueOr } from '../lib/envValue'

const filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(filename)

export const Media: CollectionConfig = {
  slug: 'media',
  labels: {
    singular: 'Медиафайл',
    plural: 'Медиа',
  },
  access: {
    create: adminOrEditor,
    delete: adminOrEditor,
    read: anyone,
    update: adminOrEditor,
  },
  admin: {
    defaultColumns: ['filename', 'alt', 'updatedAt'],
  },
  hooks: {
    // SVG не храним (промт КАРМАНА #1149): `mimeTypes: ['image/*']` SVG
    // пропускает (allow-list проверяется префиксом), а правило «SVG не
    // храним» держала только граница доставки. Правило одно на портал —
    // lib/mediaTypes.ts.
    beforeChange: [rejectSvgUpload],
  },
  fields: [
    {
      name: 'alt',
      type: 'text',
      label: 'Описание (alt)',
    },
    {
      name: 'caption',
      type: 'text',
      label: 'Подпись',
    },
  ],
  upload: {
    // ⚠️ В standalone-сборке Next относительный staticDir (через import.meta.url)
    // «запекается» в АБСОЛЮТНЫЙ путь СБОРОЧНОЙ машины и на проде файлы не находятся.
    // Поэтому на проде задаём MEDIA_DIR (персистентный каталог вне релиз-директории)
    // в prod-env бокса (EnvironmentFile юнита) — читается в рантайме. Локально env нет →
    // относительный путь как прежде.
    // Значение переменной окружения — по общему правилу портала
    // (`lib/envValue.ts::envValueOr`): пустое или пробельное значение — «не
    // задано», и берётся путь по умолчанию (промт КАРМАНА #1198).
    staticDir: envValueOr(
      process.env.MEDIA_DIR,
      path.resolve(dirname, '../../public/media'),
    ),
    focalPoint: true,
    mimeTypes: ['image/*'],
    imageSizes: [
      { name: 'thumbnail', width: 400 },
      { name: 'card', width: 768 },
      { name: 'wide', width: 1920 },
    ],
  },
}
