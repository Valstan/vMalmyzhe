// Правило «куда ведёт редирект портала» — ОДНО место.
//
// Два правила живут в одном модуле, потому что опасность у них одна и та же:
// значение приходит СНАРУЖИ, а адрес собирается функцией `new URL(значение,
// база)` — и разбор URL ПЕРЕПИСЫВАЕТ значение ДО того, как мы его увидим.
//
// ⚠️ Управляющие символы (промт КАРМАНА #509). WHATWG-разбор URL выбрасывает
// из адреса ASCII-табуляцию и перевод строки (LF/CR) ДО разбора. Поэтому
// «внутренний путь» '/\n//evil.example' — по всем прочим проверкам совершенно
// обычный — после разбора становится '//evil.example', то есть
// ПРОТОКОЛ-ОТНОСИТЕЛЬНЫМ адресом:
//   new URL('/\n//evil.example', 'https://portal.example/') → 'https://evil.example/'
//
// Гард возврата ловил обратный слэш ('/\evil.example') ровно по этой же
// причине — символ, который браузер считает разделителем хоста, — но про
// управляющие символы не знал: гард их прощал, а редирект уводил человека на
// чужой дом. Тот же приём работает и с АБСОЛЮТНЫМ адресом, и там он даже
// опаснее: control-символ выбрасывается из ХОСТА, поэтому
// 'https://portal.example\n@evil.example/' превращается в
// 'https://portal.example@evil.example/' — userinfo с именем нашего хоста, а
// настоящий хост — чужой.
//
// Обратный слэш опасен так же: WHATWG считает его разделителем наравне с
// прямым, поэтому 'https:/\evil.example/' — это 'https://evil.example/'.
//
// Именно поэтому проверка «управляющих символов и обратного слэша нет» —
// часть ПРАВИЛА, а не деталь реализации: обойти её нельзя, не переписав
// правило целиком.

/** Управляющие символы: их выбрасывает разбор URL (ASCII tab/LF/CR и прочие C0). */
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/

/**
 * Значение, из которого разбор URL может получить адрес чужого дома.
 *
 * @param value адрес из внешнего источника
 */
const isUnsafeValue = (value: string): boolean =>
  CONTROL_CHARS.test(value) || value.includes('\\')

/**
 * Внутренний абсолютный путь портала ('/x…') — или null.
 *
 * Пускаем только путь от корня: не протокол-относительный ('//host'), без
 * обратного слэша и без управляющих символов (см. начало модуля). Всё
 * остальное — «такого адреса у нас нет».
 *
 * @param raw значение из внешнего источника (query, форма, подпись cookie)
 */
export const safeInternalPath = (raw: string | null | undefined): string | null => {
  if (typeof raw !== 'string') return null
  if (raw.length < 2 || raw.length > 512) return null
  if (!raw.startsWith('/') || raw.startsWith('//')) return null
  if (isUnsafeValue(raw)) return null
  return raw
}

/**
 * Цель редиректа: путь от корня сайта ('/x…') или полный http(s)-адрес — или
 * null.
 *
 * Две формы:
 *   * путь от корня — собирается с базой сайта ('/pages/reklama');
 *   * полный http(s)-адрес — внешняя площадка или другая страница портала
 *     (оставляем как есть).
 *
 * Всё прочее — ссылка непригодная: клик даёт отказ и строку в журнал, а не
 * 500 и не уход на чужой дом.
 *
 * @param raw значение из внешнего источника (ссылка баннера)
 * @param baseUrl база сайта, с которой собирается путь от корня
 */
export const safeRedirectTarget = (
  raw: string | null | undefined,
  baseUrl: string,
): string | null => {
  if (typeof raw !== 'string') return null
  const value = raw.trim()
  if (!value) return null
  // Проверка ОДНА на обе формы: управляющий символ переписывает и путь, и хост
  // абсолютного адреса (см. начало модуля).
  if (isUnsafeValue(value)) return null

  // Путь от корня сайта: '/pages/reklama'.
  if (value.startsWith('/')) {
    if (value.startsWith('//')) return null
    try {
      return new URL(value, baseUrl).toString()
    } catch {
      return null
    }
  }

  // Полный адрес: внешний сайт или другая страница портала.
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return value
  } catch {
    return null
  }
}
