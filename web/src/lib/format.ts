// Правило «какая дата у новости» — ОДНО место на проект.
//
// Причина (промт КАРМАНА #554). Правило было написано дважды и разошлось:
//
//   * сайт (`formatPostDate`) считал дату в часовом поясе СЕРВЕРА —
//     `toLocaleDateString` без `timeZone` берёт пояс процесса. На проде это
//     была Москва, но правило зависело от того, ГДЕ запущен сервер;
//   * llms.txt резал ту же дату по-UTC (`slice(0, 10)` от ISO-строки).
//
// Для вечернего поста это РАЗНЫЕ числа. Пост от 00:30 по московскому — это
// 2026-12-01T21:30Z: сайт показывал «2 декабря 2026 г.», а llms.txt писал
// «2026-12-01». Читатель и машина видели разные даты одной и той же новости.
//
// Теперь правило одно и явное: дата новости — по московскому времени (Малмыж),
// и на сайте, и в llms.txt. Часовой пояс задан явно, а не «как у сервера».
//
// Константа — только для модуля: наружу она не нужна (knip валит неиспользуемый
// экспорт).
const POST_TIME_ZONE = 'Europe/Moscow'

// Форматирование даты новости/страницы в русском виде. Возвращает пустую строку
// для пустого/некорректного значения.
export function formatPostDate(value?: string | null): string {
  if (!value) return ''
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString('ru-RU', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: POST_TIME_ZONE,
  })
}

// Дата новости в виде «ГГГГ-ММ-ДД» — по тому же правилу (Москва).
//
// Нужна там, где дата идёт в машиночитаемый файл (llms.txt): там нужен
// ISO-вид, а не «2 декабря 2026 г.». Порядок частей собираем самим
// `formatToParts`, а не берём из локализованной строки: так результат не
// зависит от того, как ICU расставил части в конкретной локали.
export function postDateIso(value?: string | null): string {
  if (!value) return ''
  const d = new Date(value)
  if (Number.isNaN(d.getTime())) return ''
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: POST_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d)
  const get = (type: 'year' | 'month' | 'day'): string =>
    parts.find((p) => p.type === type)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')}`
}
