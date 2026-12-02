import { getPayload, type Payload, type Where } from 'payload'
import { NextResponse } from 'next/server'
import config from '../../../../payload.config'
import {
  asText,
  buildPostData,
  contentMediaIds,
  fetchImage,
  findDuplicateByTitle,
  imageExtensionFor,
  isHttpUrl,
  normalizeVideos,
  planMediaDelivery,
  postMediaIds,
  secretMatches,
  selectStaleMediaIds,
  titleFromText,
  toMediaId,
  type IncomingVideo,
} from '../../../../lib/ingest'

// Ingest-эндпойнт контент-конвейера (M0, news-portal-concept §3).
// Сарафан (шлюз #062) присылает пост из ВК «Малмыж-Инфо» POST'ом; сайт в ВК
// сам НЕ ходит. Защита — общий ключ GATEWAY_KEY_VMALMYZHE (#008, как Казанская).
//
// Контракт: POST /api/ingest/posts, заголовок X-Gateway-Key (или Bearer), JSON:
// {
//   vkPostId:  string   — обязателен, ключ идемпотентности (напр. "-12345_678")
//   sourceUrl: string   — обязателен, ссылка на оригинал в ВК (атрибуция, §9)
//   title?:    string   — если нет, берём начало текста
//   text?:     string   — plain text поста (абзацы через \n)
//   section?:  string   — slug рубрики (мапится классификатором setka)
//   date?:     string   — ISO-дата оригинального поста
//   images?:   Array<string | { url: string; alt?: string }> — медиа
//                        перекладываем к себе (ВК-CDN протухает, урок G56/G63)
//   videos?:   Array<string | { url: string; title?: string }> — видео НЕ
//                        перекладываем: ссылка на плеер ВК встраивается в текст
//                        (RichText рендерит iframe video_ext.php; решение
//                        владельца 05.08 — без тяжёлых файлов у нас)
//   publishedAt?: string — дата публикации; если не передана, Payload проставит
//                        текущую (hook populatePublishedAt)
//   publish?:  boolean  — ЯВНАЯ публикация вместо draft, см. ниже
// }
//
// Поведение: по умолчанию draft (автопубликации нет до enforcing-метрики,
// mandate 07-26) — автоматический конвейер Сарафана флаг не шлёт, и эта гарантия
// для него сохраняется без изменений. `publish: true` — осознанное действие
// оператора, заведено по прямому заказу владельца 08-03 (наполнение портала из
// «Малмыж-Инфо» силами сессии).
//
// ⚠️ Публикация требует ВТОРОГО секрета `INGEST_PUBLISH_KEY` в заголовке
// `X-Publish-Key` (#107, предупреждение brain в G211-письме 07-31): общий ключ
// шлюза доказывает, что предъявитель — «шлюз», и ничего не доказывает про право
// публиковать. Пока ingest был всегда-draft, это гасилось конструктивно; с
// появлением флага «всегда draft» перестал быть последней линией, поэтому
// способность публиковать отделена от способности присылать. Ключа нет или он
// неверен — пост всё равно создаётся, но черновиком, и в ответ идёт warning
// (деградация безопасная, доставка контента не теряется).
// Повторная доставка того же vkPostId не дублирует — draft обновляется,
// published не трогается. Рубрика при повторе не перезаписывается — она
// принадлежит редактору; пустая дозаполняется (#095).

type IncomingImage = string | { url: string; alt?: string }

const MAX_IMAGES = 10
const MAX_IMAGE_BYTES = 15 * 1024 * 1024
const FETCH_TIMEOUT_MS = 20_000

// Окно и глубина просмотра для поиска дубля по заголовку. Окно — неделя (как
// и раньше), глубина — предохранитель: постов за неделю на портале единицы.
const DEDUP_WINDOW_DAYS = 7
const DEDUP_SCAN_LIMIT = 200

// Право публиковать — отдельный секрет, не тот, которым авторизуется доставка.
const mayPublish = (request: Request): boolean =>
  secretMatches(request.headers.get('x-publish-key') ?? '', process.env.INGEST_PUBLISH_KEY)

const isAuthorized = (request: Request): boolean => {
  const given =
    request.headers.get('x-gateway-key') ??
    request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ??
    ''
  return secretMatches(given, process.env.GATEWAY_KEY_VMALMYZHE)
}

// Медиа, на которые ещё кто-то ссылается: пост (обложка, галерея и картинки
// в ТЕКСТЕ), баннер (картинка), страница (картинка и картинки в ТЕКСТЕ).
// Проверка обязательна: внешние ключи на media — `set null` (обложка, баннер,
// страница) и `cascade` (галерея), то есть удаление файла, который ещё
// где-то нужен, МОЛЧА убрал бы картинку с чужого места — без единой ошибки.
// А на картинку в ТЕКСТЕ внешнего ключа нет вовсе (ссылка лежит в jsonb), там
// исчезновение выглядит ещё тише: узел остаётся, а картинки нет.
// Промт КАРМАНА #875.
const findReferencedMediaIds = async (
  payload: Payload,
  ids: number[],
): Promise<Set<number>> => {
  const referenced = new Set<number>()
  if (!ids.length) return referenced

  const postRefs: Where[] = []
  for (const id of ids) {
    postRefs.push({ cover: { equals: id } })
    postRefs.push({ gallery: { equals: id } })
  }
  const posts = await payload.find({
    collection: 'posts',
    where: { or: postRefs },
    draft: true,
    limit: 100,
    pagination: false,
  })
  for (const post of posts.docs) {
    for (const id of postMediaIds(post)) referenced.add(id)
  }

  const banners = await payload.find({
    collection: 'banners',
    where: { or: ids.map((id) => ({ image: { equals: id } })) },
    limit: 100,
    pagination: false,
  })
  for (const banner of banners.docs) {
    const id = toMediaId(banner.image)
    if (id !== undefined) referenced.add(id)
  }

  const pages = await payload.find({
    collection: 'pages',
    where: { or: ids.map((id) => ({ heroImage: { equals: id } })) },
    // У страниц есть черновики: картинка может быть поставлена в несохранённой
    // правке. Без draft её не видно — и файл удалился бы под руку редактора.
    draft: true,
    limit: 100,
    pagination: false,
  })
  for (const page of pages.docs) {
    const id = toMediaId(page.heroImage)
    if (id !== undefined) referenced.add(id)
    // Картинки в ТЕКСТЕ страницы — те же картинки страницы (правило «список
    // картинок поста — целое», промт КАРМАНА #875): ссылка на них лежит в
    // jsonb, внешнего ключа нет, поэтому удаление файла не гасило узел —
    // картинка исчезала со страницы молча.
    for (const mediaId of contentMediaIds(page.content)) referenced.add(mediaId)
  }

  return referenced
}

export async function POST(request: Request): Promise<NextResponse> {
  if (!process.env.GATEWAY_KEY_VMALMYZHE) {
    return NextResponse.json({ error: 'ingest is not configured' }, { status: 503 })
  }
  if (!isAuthorized(request)) {
    return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  }

  let body: {
    vkPostId?: string
    sourceUrl?: string
    title?: string
    text?: string
    section?: string
    date?: string
    images?: IncomingImage[]
    videos?: IncomingVideo[]
    publishedAt?: string
    publish?: boolean
  }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'invalid JSON body' }, { status: 400 })
  }

  const vkPostId = typeof body.vkPostId === 'string' ? body.vkPostId.trim() : ''
  const sourceUrl = typeof body.sourceUrl === 'string' ? body.sourceUrl.trim() : ''
  const text = typeof body.text === 'string' ? body.text.trim() : ''
  const title =
    (typeof body.title === 'string' && body.title.trim()) || titleFromText(text)

  if (!vkPostId) return NextResponse.json({ error: 'vkPostId is required' }, { status: 400 })
  if (!sourceUrl) return NextResponse.json({ error: 'sourceUrl is required' }, { status: 400 })
  // Ссылка на оригинал уходит в href на карточке новости («Источник: …») и в
  // JSON-LD. Схему проверяем на границе: значение из источника не должно
  // становиться исполняемым адресом на нашем домене.
  if (!isHttpUrl(sourceUrl)) {
    return NextResponse.json(
      { error: 'sourceUrl must be an http(s) URL' },
      { status: 400 },
    )
  }
  if (!title) return NextResponse.json({ error: 'title or text is required' }, { status: 400 })

  const payload = await getPayload({ config })
  const warnings: string[] = []
  let publish = body.publish === true
  if (publish && !mayPublish(request)) {
    publish = false
    warnings.push('publish ignored: valid X-Publish-Key required, saved as draft')
  }
  const videos = normalizeVideos(body.videos, warnings)

  // Рубрика по slug от классификатора; неизвестный slug — не ошибка (draft
  // поправит оператор), но сигналим в ответе.
  let sectionId: number | undefined
  if (typeof body.section === 'string' && body.section.trim()) {
    const found = await payload.find({
      collection: 'sections',
      where: { slug: { equals: body.section.trim() } },
      limit: 1,
    })
    if (found.docs[0]) sectionId = found.docs[0].id
    else warnings.push(`unknown section slug: ${body.section.trim()}`)
  }

  // Идемпотентность по VK post-id: повторная доставка не создаёт дубль.
  const existing = await payload.find({
    collection: 'posts',
    where: { 'source.vkPostId': { equals: vkPostId } },
    draft: true,
    limit: 1,
  })
  const existingPost = existing.docs[0]

  if (existingPost && existingPost._status === 'published') {
    // Опубликованное руками не перетираем автоматикой.
    return NextResponse.json(
      { created: false, updated: false, id: existingPost.id, warnings },
      { status: 200 },
    )
  }

  // Дубль той же новости от другого паблика: тот же заголовок за последние
  // 7 дней под другим vkPostId. Не создаём и медиа не качаем — отвечаем,
  // чей это дубль. Повторная доставка СВОЕГО vkPostId сюда не попадает.
  //
  // Выборка — по окну даты, а не по точному заголовку: `equals` в Postgres
  // сравнивает строки регистрозависимо, поэтому варианты «другой регистр» и
  // «лишний пробел» до сравнения в коде просто не доходили.
  if (!existingPost) {
    const weekAgo = new Date(
      Date.now() - DEDUP_WINDOW_DAYS * 24 * 3600 * 1000,
    ).toISOString()
    const recent = await payload.find({
      collection: 'posts',
      where: { createdAt: { greater_than: weekAgo } },
      draft: true,
      sort: '-createdAt',
      limit: DEDUP_SCAN_LIMIT,
    })
    const dup = findDuplicateByTitle(recent.docs, title, vkPostId)
    if (dup) {
      warnings.push(`duplicate title of post ${dup.id} (${dup.source?.vkPostId}); skipped`)
      return NextResponse.json(
        { created: false, updated: false, duplicateOf: dup.id, warnings },
        { status: 200 },
      )
    }
  }

  // Медиа перекладываем к себе (не храним ВК-CDN-ссылки как основные).
  const imagesGiven = Array.isArray(body.images)
  const images = imagesGiven ? (body.images as IncomingImage[]).slice(0, MAX_IMAGES) : []
  if (imagesGiven && body.images!.length > MAX_IMAGES) {
    warnings.push(`images truncated to ${MAX_IMAGES}`)
  }
  const mediaIds: number[] = []
  for (const [index, image] of images.entries()) {
    const url = typeof image === 'string' ? image : image?.url
    const alt = asText(typeof image === 'object' ? image?.alt : undefined) || title
    if (!url || typeof url !== 'string' || !isHttpUrl(url)) {
      warnings.push(`image ${index}: invalid url`)
      continue
    }
    try {
      const { data: bytes, mime } = await fetchImage(url, {
        maxBytes: MAX_IMAGE_BYTES,
        timeoutMs: FETCH_TIMEOUT_MS,
      })
      const extension = imageExtensionFor(mime)
      if (!extension) throw new Error(`unsupported image type: ${mime}`)
      const media = await payload.create({
        collection: 'media',
        data: { alt },
        file: {
          data: bytes,
          mimetype: mime,
          name: `vk-${vkPostId.replace(/[^\w-]/g, '_')}-${index}.${extension}`,
          size: bytes.length,
        },
      })
      mediaIds.push(media.id)
    } catch (error) {
      warnings.push(`image ${index}: ${error instanceof Error ? error.message : 'fetch failed'}`)
    }
  }

  // План доставки картинок (одно правило — lib/ingest.ts, planMediaDelivery):
  // список картинок поста заменяется ЦЕЛИКОМ или не заменяется вовсе.
  // Неполная доставка (протухшая ссылка ВК-CDN, таймаут, не тот тип файла) —
  // это НЕ «у поста нет картинок»: прежние картинки и их файлы остаются.
  //
  // Прежние картинки ТЕКСТА — часть того же списка (промт КАРМАНА #526):
  // upload-узлы текста ссылаются на media так же, как обложка и галерея.
  const previousInlineMediaIds = existingPost ? contentMediaIds(existingPost.content) : []
  const plan = planMediaDelivery(
    imagesGiven ? images.length : null,
    mediaIds,
    previousInlineMediaIds,
  )
  if (plan.outcome === 'keep' && imagesGiven && images.length > 0) {
    warnings.push(
      `images incomplete (${mediaIds.length} of ${images.length}): previous pictures kept`,
    )
  }

  const data = buildPostData({
    title,
    text,
    vkPostId,
    sourceUrl,
    publish,
    videos,
    mediaIds,
    // Картинки в ТЕКСТЕ — по тому же плану: при неполной доставке остаются
    // прежние, а не новые (новые освобождаются как «не дошедшие до поста», и
    // ссылка на удалённый файл молча обнулялась бы).
    inlineMediaIds: existingPost ? plan.inlineMediaIds : undefined,
    date: asText(body.date),
    publishedAt: asText(body.publishedAt),
    sectionId,
    nowIso: new Date().toISOString(),
    // Прежние даты поста: если источник не прислал дату, новость не должна
    // «свежеть» от каждой передоставки (запасная дата = момент доставки).
    existing: existingPost
      ? { date: existingPost.date, publishedAt: existingPost.publishedAt }
      : undefined,
  })
  if (!body.date) {
    warnings.push(
      existingPost
        ? 'date missing: kept the previous one'
        : 'date missing: set to delivery time',
    )
  }

  if (existingPost) {
    // Draft уже есть — обновляем содержимое (правки поста в ВК доезжают),
    // медиа при повторе не дублируем: новые файлы заменяют список целиком.
    //
    // Рубрику при повторе НЕ перезаписываем (#095, проверка слоёв 07-28):
    // классификатор даёт догадку, дальше поле принадлежит редактору — иначе
    // ручное исправление мисклассификации откатывается следующей же доставкой
    // того же vkPostId. Пустую рубрику дозаполнить можно: так пост, приехавший
    // с ещё не заведённым slug'ом, получит её, когда рубрика появится.
    //
    // Картинки — по плану доставки (lib/ingest.ts, planMediaDelivery): список
    // картинок заменяется целиком (полная доставка) или не заменяется вовсе
    // (доставка неполная — прежние картинки и их файлы остаются).
    // Прежний список картинок поста — ЦЕЛОЕ (обложка, галерея и картинки в
    // ТЕКСТЕ): правило «список картинок поста — целое» (#492) на стороне
    // освобождения применялось только половиной — обложкой и галереей
    // (промт КАРМАНА #875).
    const oldMediaIds = postMediaIds(existingPost)
    const updated = await payload.update({
      collection: 'posts',
      id: existingPost.id,
      data: {
        ...data,
        ...plan.fields,
        section: existingPost.section ? undefined : sectionId,
      },
      draft: !publish,
    })

    if (plan.releaseStale) {
      // Освобождение заменённых файлов: прежние картинки поста больше ему не
      // принадлежат, а коллекция media осиротевшие файлы сама не убирает (на
      // каждый файл ещё три размера). Удаляем только то, на что больше никто
      // не ссылается, — иначе FK сделает это молча и картинка исчезнет с чужого
      // места без единой ошибки.
      //
      // Что пост ссылается ПОСЛЕ правки: новая обложка, новая галерея и те
      // картинки ТЕКСТА, которые в тексте остались. Текст мог и не
      // пересобираться (пост без текста и видео — пересобирать нечего), и
      // тогда в посте остаются ПРЕЖНИЕ картинки текста: освобождать их нельзя,
      // они ещё показываются. Раньше эта тонкость была не видна — прежние
      // картинки текста просто не попадали в список на освобождение.
      const keptTextMediaIds =
        data.content === undefined
          ? previousInlineMediaIds
          : (plan.inlineMediaIds ?? previousInlineMediaIds)
      const newMediaIds = [...new Set([...mediaIds, ...keptTextMediaIds])]
      const stale = selectStaleMediaIds(oldMediaIds, newMediaIds)
      if (stale.length) {
        const referenced = await findReferencedMediaIds(payload, stale)
        for (const id of stale) {
          if (referenced.has(id)) continue
          try {
            await payload.delete({ collection: 'media', id })
          } catch (error) {
            warnings.push(
              `media ${id}: not deleted: ${error instanceof Error ? error.message : 'delete failed'}`,
            )
          }
        }
      }
    } else if (mediaIds.length) {
      // Доставка неполная: файлы, которые мы довезли, в пост не пошли (список
      // картинок остался прежним) — на них ничего не ссылается, и оставлять их
      // значит копить файлы на проде (то, что чинили в #412).
      for (const id of mediaIds) {
        try {
          await payload.delete({ collection: 'media', id })
        } catch (error) {
          warnings.push(
            `media ${id}: not deleted: ${error instanceof Error ? error.message : 'delete failed'}`,
          )
        }
      }
    }

    return NextResponse.json(
      { created: false, updated: true, published: publish, id: updated.id, warnings },
      { status: 200 },
    )
  }

  const created = await payload.create({
    collection: 'posts',
    data,
    draft: !publish,
  })
  return NextResponse.json(
    { created: true, published: publish, id: created.id, warnings },
    { status: 201 },
  )
}
