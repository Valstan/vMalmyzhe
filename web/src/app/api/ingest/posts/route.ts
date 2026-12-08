import { getPayload, type Payload } from 'payload'
import { NextResponse } from 'next/server'
import config from '../../../../payload.config'
import {
  asText,
  buildPostData,
  capIncomingList,
  contentMediaIds,
  fetchImage,
  findDuplicateByTitle,
  imageExtensionFor,
  isHttpUrl,
  isParseableDate,
  MAX_IMAGES,
  normalizeVideos,
  planMediaDelivery,
  postMediaIds,
  secretMatches,
  selectStaleMediaIds,
  titleFromText,
  type IncomingVideo,
  type PostDocLike,
} from '../../../../lib/ingest'
import { collectReferencedMediaIds } from '../../../../lib/mediaReferences'
import { PAGE_SIZE, readAllPages } from '../../../../lib/pagination'
import { gatewayKey, publishKey } from '../../../../lib/ingestKeys'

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

const MAX_IMAGE_BYTES = 15 * 1024 * 1024
const FETCH_TIMEOUT_MS = 20_000

// Окно и глубина просмотра для поиска дубля по заголовку. Окно — неделя (как
// и раньше). Глубина просмотра — не потолок: посты окна читаются ЦЕЛИКОМ,
// постранично (lib/pagination.ts — то же правило, что рубрики, баннеры, карта
// сайта и ссылки на медиа; промт КАРМАНА #1160).
const DEDUP_WINDOW_DAYS = 7

// Право публиковать — отдельный секрет, не тот, которым авторизуется доставка.
// Чтение обоих ключей — ОДНО место (`lib/ingestKeys.ts`): правило «значение
// задано» там общее с проектом (промт КАРМАНА #1134), то есть пробельное
// значение — «не задано».
const mayPublish = (request: Request): boolean =>
  secretMatches(request.headers.get('x-publish-key') ?? '', publishKey())

const isAuthorized = (request: Request, expected: string): boolean => {
  const given =
    request.headers.get('x-gateway-key') ??
    request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ??
    ''
  return secretMatches(given, expected)
}

// Медиа, на которые ещё кто-то ссылается: пост (обложка, галерея и картинки
// в ТЕКСТЕ), баннер (картинка), страница (картинка и картинки в ТЕКСТЕ).
// Правило живёт в одном месте — lib/mediaReferences.ts (промт КАРМАНА #895).

// Удаление файла картинки — ОДНО место на маршрут (промт КАРМАНА #963).
//
// Правило было написано дважды: в ветке «освобождение заменённых файлов» и в
// ветке «доставка неполная, довезенные файлы в пост не пошли» — копия копии:
// правка в одной не доезжала до другой (например, «файл удалился — предупреждение
// в ответе» — можно было поменять в одной ветке и забыть про другую).
//
// Поведение прежнее: сбой удаления НЕ роняет доставку — о нём сообщаем в
// предупреждениях ответа.
const deleteMediaQuietly = async (
  payload: Payload,
  id: number,
  warnings: string[],
): Promise<void> => {
  try {
    await payload.delete({ collection: 'media', id })
  } catch (error) {
    warnings.push(
      `media ${id}: not deleted: ${error instanceof Error ? error.message : 'delete failed'}`,
    )
  }
}

// Отказ записи поста — внятный ответ и освобождение скачанных файлов.
//
// Причина (промт КАРМАНА #1481). Запись поста была ЕДИНСТВЕННЫМ местом в
// маршруте без обработки отказа: ошибка записи (валидация Payload, сбой БД,
// дрейф схемы) уходила непойманным исключением — то есть публичная граница
// отвечала «сервер сломался» БЕЗ ПРИЧИНЫ, новость терялась (пост не создан),
// и ни оператор, ни шлюз не видели, что произошло. Ровно тот класс, что закрыт
// в промте КАРМАНА #1404 для непригодной даты: значение извне проверяется на
// границе, а отказ называет свой факт.
//
// И второе — про файлы. К моменту записи поста картинки доставки УЖЕ лежат в
// коллекции Media (по одной на каждую картинку, скачаны раньше по маршруту), но
// на них ещё никто не ссылается: пост не записан. Отказ оставлял их навсегда —
// осиротевшие файлы на проде (тот же класс, что закрывался в #412: «копили
// файлы на проде»). Освобождаем их — на них действительно никто не ссылается.
//
// ⚠️ Причина отказа — В ЖУРНАЛ, не в ответ: детали наружу не выдаём (то же, что
// в маршрутах входа: «ЕСА недоступна — портал цел, деталей наружу не
// раскрываем»). Ответ — с внятным кодом: отказ валидации — это ошибка данных
// (400), всё остальное — сбой сервиса (500).
const postWriteFailed = async (
  payload: Payload,
  error: unknown,
  mediaIds: number[],
  warnings: string[],
): Promise<NextResponse> => {
  // Файлы доставки не привязаны ни к чему — освобождаем их. Сбой удаления не
  // мешает ответу: причина отказа важнее (сбой удаления — в предупреждениях).
  for (const id of mediaIds) {
    await deleteMediaQuietly(payload, id, warnings)
  }
  const reason = error instanceof Error ? error.message : String(error)
  payload.logger.error(`ingest: пост не записан: ${reason}`)
  const status = (error as { status?: unknown } | null | undefined)?.status
  if (status === 400) {
    return NextResponse.json({ error: 'post rejected by validation', warnings }, { status: 400 })
  }
  return NextResponse.json({ error: 'post write failed', warnings }, { status: 500 })
}

export async function POST(request: Request): Promise<NextResponse> {
  // Ключ доставки — по общему правилу «значение задано» (lib/ingestKeys.ts):
  // пустое или пробельное значение — «не задано», то есть доставка не
  // настроена (503), а не «ищи ключ» (401).
  const expected = gatewayKey()
  if (!expected) {
    return NextResponse.json({ error: 'ingest is not configured' }, { status: 503 })
  }
  if (!isAuthorized(request, expected)) {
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
    const parsed: unknown = await request.json()
    // Тело доставки — ОБЪЕКТ. «null», массив или строка — это не тело
    // доставки: разбор JSON проходит (всё это валидный JSON), а вот чтение
    // поля на «null» бросает TypeError.
    //
    // Причина (промт КАРМАНА #1311). Прежде такой случай падал мимо всякой
    // проверки: маршрут отвечал 500 (необработанный край), то есть битая
    // доставка выглядела как «сервер сломался», а не как «не то тело».
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return NextResponse.json({ error: 'invalid JSON body' }, { status: 400 })
    }
    body = parsed as typeof body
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
  // Дата новости и дата публикации — тоже значения ИЗВНЕ, и тоже уходят в
  // поля дат документа. Проверка — на границе, тем же правилом, что и для
  // sourceUrl: непригодная дата — это 400 с внятной причиной, а не 500 из
  // глубины ORM (промт КАРМАНА #1404).
  //
  // Что было. Проверки на границе не было вовсе, и дату проверял уже Payload,
  // на записи: поле даты отвечает «notValidDate», если `Date.parse` не берёт
  // значение. Отказ приходил непойманным исключением — маршрут его не ловит,
  // — то есть публичная доставка отвечала 500 («сервер сломался»), новость
  // терялась (пост не создан), и ни оператор, ни шлюз не видели причины.
  //
  // Пустая дата — это «даты нет» (прежнее поведение: запасная дата), а
  // непригодная — отказ по существу.
  const rawDate = asText(body.date)
  if (rawDate !== undefined && rawDate !== '' && !isParseableDate(rawDate)) {
    return NextResponse.json({ error: 'date must be a parseable date' }, { status: 400 })
  }
  const rawPublishedAt = asText(body.publishedAt)
  if (
    rawPublishedAt !== undefined &&
    rawPublishedAt !== '' &&
    !isParseableDate(rawPublishedAt)
  ) {
    return NextResponse.json(
      { error: 'publishedAt must be a parseable date' },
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
  //
  // Посты окна читаются ЦЕЛИКОМ, постранично — тем же правилом, что рубрики,
  // баннеры, карта сайта и подсчёт ссылок на медиа (`lib/pagination.ts`, промт
  // КАРМАНА #911). Раньше здесь стоял молчаливый потолок `limit: 200`: посты
  // за пределом просто не попадали в скан, то есть дубль (одна и та же новость
  // от другого паблика) переставал ловиться — тихо, без единой ошибки. Тот же
  // класс, что проект закрывал для рубрик (#928) и баннеров (#963).
  if (!existingPost) {
    const weekAgo = new Date(
      Date.now() - DEDUP_WINDOW_DAYS * 24 * 3600 * 1000,
    ).toISOString()
    const recent = await readAllPages<PostDocLike>(async (page) => {
      const res = await payload.find({
        collection: 'posts',
        where: { createdAt: { greater_than: weekAgo } },
        draft: true,
        sort: '-createdAt',
        limit: PAGE_SIZE,
        page,
        pagination: true,
      })
      return { docs: res.docs as PostDocLike[], totalPages: res.totalPages }
    })
    const dup = findDuplicateByTitle(recent, title, vkPostId)
    if (dup) {
      warnings.push(`duplicate title of post ${dup.id} (${dup.source?.vkPostId}); skipped`)
      return NextResponse.json(
        { created: false, updated: false, duplicateOf: dup.id, warnings },
        { status: 200 },
      )
    }
  }

  // Медиа перекладываем к себе (не храним ВК-CDN-ссылки как основные).
  //
  // Потолок на входящий список — общее правило (`lib/ingest.ts::capIncomingList`),
  // а не копия здесь (промт КАРМАНА #1361). Прежде срез по `MAX_IMAGES` и строка
  // «images truncated to 10» были написаны в маршруте, а та же правило для видео
  // жило в библиотеке: правка в одной копии не доезжала до другой, и копия
  // картинок не была покрыта ни одной проверкой.
  const imagesGiven = Array.isArray(body.images)
  const images = imagesGiven
    ? capIncomingList(body.images as IncomingImage[], MAX_IMAGES, 'images', warnings)
    : []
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
  // ⚠️ Путь СОЗДАНИЯ и путь ОБНОВЛЕНИЯ поста расходятся в одном случае, и
  // расхождение тут намеренное (промт КАРМАНА #1295).
  //
  // При неполной доставке план отдаёт «оставить»: у поста, который УЖЕ есть,
  // остаются прежние картинки (список картинок — целое, #492), а довезённые
  // файлы освобождаются — на них ничего не ссылается. У НОВОГО поста прежних
  // картинок нет, поэтому довезённые становятся его картинками: пост получает
  // неполный список.
  //
  // Свести это к одному поведению — значило бы либо убрать у нового поста
  // довезённые картинки (функциональность убыла бы: человек увидел бы пост
  // без картинок вместо поста с частью), либо оставить старые посты с неполным
  // списком (правило #492 перестало бы действовать). Оба решения — про
  // СОДЕРЖАНИЕ, а не про обслуживание, и по границе §6 задания меняет внешнее
  // поведение нельзя. Поэтому расхождение зафиксировано и названо в
  // предупреждении ответа, а не спрятано.
  //
  // Вопрос к владельцу (не решён здесь): какое поведение правильное для нового
  // поста при неполной доставке — довезённые картинки (как сейчас) или
  // никаких.
  if (plan.outcome === 'keep' && imagesGiven && images.length > 0) {
    // Предупреждение говорит ТОЧНО, что осталось у поста (промт КАРМАНА #1295).
    //
    // Прежде здесь стояло одно на оба случая: «previous pictures kept» — то есть
    // «остались прежние картинки». Для ПОСТА, который уже есть, это правда:
    // доставка неполная, и прежние картинки остаются (список картинок — целое,
    // промт КАРМАНА #492). Для НОВОГО поста прежних картинок НЕТ — там
    // «остались» довезённые, то есть пост получил НЕПОЛНЫЙ список.
    //
    // Значит, журнал доставки врал: оператор (и шлюз Сарафана) читал
    // «остались прежние» и не видел, что у нового поста картинок меньше, чем
    // прислал источник. Тот же класс, что закрыт для сброса ISR-кэша (#1282),
    // каталога услуг (#1260) и пустого/неизвестного состояния (#789).
    warnings.push(
      existingPost
        ? `images incomplete (${mediaIds.length} of ${images.length}): previous pictures kept`
        : `images incomplete (${mediaIds.length} of ${images.length}): the new post keeps the delivered pictures`,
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
    // Содержимое поста пересобирается, если доставка принесла текст или видео.
    // При НЕПОЛНОЙ доставке (список картинок поста не заменяется — план «оставить»)
    // и доставке без текста и видео пересобирать нечего: пересборка из пустого
    // текста даёт ПУСТЫЙ документ, то есть прежний текст новости и прежние
    // картинки в тексте исчезли бы, а их файлы остались бы (маршрут считал бы,
    // что они «ещё показываются»). То есть ровно то, что обещание «список
    // картинок поста — целое» (#492, #526) запрещает (промт КАРМАНА #1481).
    keepPreviousContent:
      Boolean(existingPost) && plan.outcome === 'keep' && !text && videos.length === 0,
    date: rawDate,
    publishedAt: rawPublishedAt,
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
    let updated: { id: number }
    try {
      updated = await payload.update({
        collection: 'posts',
        id: existingPost.id,
        data: {
          ...data,
          ...plan.fields,
          section: existingPost.section ? undefined : sectionId,
        },
        draft: !publish,
      })
    } catch (error) {
      // Отказ записи — внятный ответ; файлы доставки освобождаются (на них ещё
      // никто не ссылается: пост не записан). См. postWriteFailed.
      return await postWriteFailed(payload, error, mediaIds, warnings)
    }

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
        const referenced = await collectReferencedMediaIds(payload, stale)
        for (const id of stale) {
          if (referenced.has(id)) continue
          await deleteMediaQuietly(payload, id, warnings)
        }
      }
    } else if (mediaIds.length) {
      // Доставка неполная: файлы, которые мы довезли, в пост не пошли (список
      // картинок остался прежним) — на них ничего не ссылается, и оставлять их
      // значит копить файлы на проде (то, что чинили в #412).
      for (const id of mediaIds) {
        await deleteMediaQuietly(payload, id, warnings)
      }
    }

    return NextResponse.json(
      { created: false, updated: true, published: publish, id: updated.id, warnings },
      { status: 200 },
    )
  }

  let created: { id: number }
  try {
    created = await payload.create({
      collection: 'posts',
      data,
      draft: !publish,
    })
  } catch (error) {
    // Отказ записи — внятный ответ; файлы доставки освобождаются (на них ещё
    // никто не ссылается: пост не создан). См. postWriteFailed.
    return await postWriteFailed(payload, error, mediaIds, warnings)
  }
  return NextResponse.json(
    { created: true, published: publish, id: created.id, warnings },
    { status: 201 },
  )
}
