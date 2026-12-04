// Правило «SVG не храним» — ОДНО место на портал (промт КАРМАНА #1149).
//
// Причина. Правило жило в `lib/ingest.ts::imageExtensionFor` и было «ровно
// image/svg+xml». А тип картинки приходит из заголовка Content-Type источника
// — то есть ИЗВНЕ: «image/svg», «image/svg+xml; charset=utf-8» — это тот же
// SVG под другим именем. Такое имя проходило мимо правила, и файл с
// расширением .svg (или .svgxmlcharsetutf8) ложился на наш домен.
//
// Канон проекта: «SVG не храним» (docs/brain/LENS.md). SVG — документ со
// скриптами: на нашем домене он исполняется.
//
// Правило одно на портал: и граница доставки (`lib/ingest.ts`), и загрузка в
// коллекцию Media (`hooks/rejectSvgUpload.ts`).

/**
 * Тип по существу: без параметров («; charset=utf-8»), в нижнем регистре.
 *
 * @param mime тип файла как его назвал источник
 */
const mimeEssence = (mime: string): string =>
  (mime || '').trim().toLowerCase().split(';')[0].trim()

/**
 * SVG в любом виде: 'image/svg', 'image/svg+xml', 'image/svg+xml; charset=utf-8'.
 *
 * @param mime тип файла как его назвал источник
 */
export const isSvgImageType = (mime: string): boolean =>
  mimeEssence(mime).startsWith('image/svg')
