import { getPayload } from 'payload'
import { NextResponse } from 'next/server'
import config from '../../../../../payload.config'
import { bannerTargetUrl } from '../../../../../lib/bannerLink'
import { parseCanonicalInt } from '../../../../../lib/canonicalNumber'
import { withSerialKey } from '../../../../../lib/serial'
import { SITE_URL } from '../../../../../lib/site'

// Клик по баннеру: инкремент счётчика + redirect на целевую ссылку
// (news-portal-concept §5 — счётчик сразу, аналитика показов позже).
// Витрина M1 ставит href баннера на /api/banners/<id>/click.
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params
  // Id — каноничная запись целого числа (одно правило на проект,
  // lib/canonicalNumber.ts). Раньше тут был `Number(id)`, и «1.0», «0x1»,
  // «1e0», « 1 » вели к тому же баннеру: адресов бесконечно много, и каждый
  // из них накручивал счётчик кликов (промт КАРМАНА #446).
  const numericId = parseCanonicalInt(id)
  if (numericId === undefined) {
    return NextResponse.json({ error: 'not found' }, { status: 404 })
  }

  const payload = await getPayload({ config })

  // Чтение и запись счётчика — в одной критической секции по баннеру
  // (одно правило — lib/serial.ts). Раньше это были два запроса: «прочитал
  // N → записал N+1», и два параллельных клика по одному баннеру читали одно
  // и то же N и оба писали N+1 — одно обновление терялось (промт КАРМАНА
  // #492).
  let banner
  try {
    banner = await withSerialKey(`banner:${numericId}`, async () => {
      const found = await payload.findByID({ collection: 'banners', id: numericId })
      // Счётчик — best-effort: сбой инкремента не должен ломать переход.
      try {
        await payload.update({
          collection: 'banners',
          id: numericId,
          data: { clicks: (found.clicks ?? 0) + 1 },
          // Клик — не редакционная правка: ISR-кэш не трогаем.
          context: { disableRevalidate: true },
        })
      } catch (error) {
        payload.logger.warn(`banner ${numericId} click counter failed: ${String(error)}`)
      }
      return found
    })
  } catch (error) {
    // Отказ чтения — разбираем на два случая (промт КАРМАНА #725).
    //
    // Прежде здесь стоял `catch { return 404 }` — ЛЮБАЯ ошибка отдавалась как
    // «баннер не найден», и БЕЗ строки в журнале. То есть падение БД (или
    // дрейф схемы) было неотличимо от «баннера нет»: счётчик не рос, клик
    // уводил на 404, и узнать о поломке можно было только глазами владельца —
    // ровно тот класс, что в проекте уже описан в lib/withRetry.ts::degraded
    // («без строки в журнале полное падение БД выглядит как "на портале просто
    // пусто"»).
    //
    // «Баннера нет» — это Payload NotFound (status 404), то есть штатный
    // ответ 404. Всё остальное — сбой: 500 и строка в журнале.
    const status = (error as { status?: unknown } | null | undefined)?.status
    if (status === 404) {
      return NextResponse.json({ error: 'not found' }, { status: 404 })
    }
    payload.logger.error(`banner ${numericId}: прочитать не удалось: ${String(error)}`)
    return NextResponse.json({ error: 'unavailable' }, { status: 500 })
  }

  // Открытый redirect наружу не даём: ведём только на ссылку из самого баннера.
  // Ссылка вводится руками, поэтому приводим её к виду, который понимает
  // Next: путь от корня ('/pages/reklama') собираем с базой сайта, полный
  // http(s)-адрес оставляем как есть. Непригодная ссылка — 404 и строка в
  // журнал: раньше относительный путь ронял клик в 500 («URL is malformed»).
  const target = bannerTargetUrl(banner.link, SITE_URL)
  if (!target) {
    payload.logger.warn(`banner ${numericId}: ссылка непригодна — клик не ведёт`)
    return NextResponse.json({ error: 'not found' }, { status: 404 })
  }
  return NextResponse.redirect(target, 302)
}
