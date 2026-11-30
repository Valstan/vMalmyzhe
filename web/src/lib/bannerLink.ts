// Куда ведёт клик по баннеру — ОДНО правило на редирект.
//
// Ссылка баннера вводит редактор руками (поле «Ссылка» — обычный текст), и
// раньше она уходила в `NextResponse.redirect(link)` как есть. Next требует
// АБСОЛЮТНЫЙ URL: относительный путь ('/pages/reklama') приводил к
// `URL is malformed "/pages/reklama"` — то есть клик по баннеру давал 500
// вместо перехода (а это самый обычный способ вписать ссылку: путь от корня).
//
// Правило: адрес из карточки баннера — либо полный http(s)-адрес (внешняя
// площадка), либо путь от корня сайта ('/…', который мы собираем с базой
// сайта). Всё прочее — ссылка непригодная: клик даёт 404 и строку в журнал
// сервиса, а не 500 и не уход на чужой дом.
//
// Что и почему отвергнуто:
//   * '//чужий.дом' — протокол-относительный адрес: увёл бы человека с
//     портала на чужой дом (тот же класс, что и open-redirect из #378);
//   * обратный слэш ('/\чужий.дом') — браузер считает его разделителем так
//     же, как прямой;
//   * 'javascript:…', 'data:…' — не адрес страницы;
//   * адрес без схемы ('вмалмыже.рф/статьи') — не угадываем: молча
//     превращать его в 'https://…' значит угадывать за редактора.

export const bannerTargetUrl = (
  link: string | null | undefined,
  baseUrl: string,
): string | null => {
  if (typeof link !== 'string') return null
  const value = link.trim()
  if (!value) return null

  // Путь от корня сайта: '/pages/reklama'.
  if (value.startsWith('/')) {
    if (value.startsWith('//')) return null
    if (value.includes('\\')) return null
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
