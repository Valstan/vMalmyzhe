import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { resolveUploadUrl, RichText, vkEmbedUrl } from './RichText'

describe('resolveUploadUrl', () => {
  it('payload3: relationTo/value на уровне узла, value — id', () => {
    const node = { type: 'upload', version: 3, relationTo: 'media', value: 12 }
    expect(resolveUploadUrl(node, { '12': '/api/media/file/a.jpg' })).toBe('/api/media/file/a.jpg')
  })

  it('payload3 с population: value — объект медиа', () => {
    const node = {
      type: 'upload',
      version: 3,
      relationTo: 'media',
      value: { id: 88, url: '/api/media/file/b.jpg' },
    }
    expect(resolveUploadUrl(node, { '88': '/api/media/file/map.jpg' })).toBe(
      '/api/media/file/map.jpg',
    )
    expect(resolveUploadUrl(node)).toBe('/api/media/file/b.jpg')
  })

  it('payload2: relationTo/value внутри fields', () => {
    const node = { type: 'upload', version: 2, fields: { relationTo: 'media', value: 7 } }
    expect(resolveUploadUrl(node, { '7': '/api/media/file/c.jpg' })).toBe('/api/media/file/c.jpg')
  })

  it('не media или без value → null', () => {
    expect(resolveUploadUrl({ type: 'upload', relationTo: 'other', value: 1 })).toBeNull()
    expect(resolveUploadUrl({ type: 'upload', relationTo: 'media' })).toBeNull()
    expect(resolveUploadUrl({ type: 'paragraph' })).toBeNull()
  })
})

describe('vkEmbedUrl', () => {
  it('ссылка на видео ВК → iframe-адрес', () => {
    expect(vkEmbedUrl('https://vk.com/video-158787639_456239048')).toBe(
      'https://vk.com/video_ext.php?oid=-158787639&id=456239048',
    )
  })
  it('player-URL с hash оставляет как есть', () => {
    const u = 'https://vk.com/video_ext.php?oid=-158787639&id=456239048&hash=abc123'
    expect(vkEmbedUrl(u)).toBe(u)
  })
  it('не-VK ссылка → null', () => {
    expect(vkEmbedUrl('https://example.com/video')).toBeNull()
  })
  it('ссылка без схемы → iframe-адрес (как было)', () => {
    expect(vkEmbedUrl('vk.com/video-158787639_456239048')).toBe(
      'https://vk.com/video_ext.php?oid=-158787639&id=456239048',
    )
  })
  it('поддомен vk.com → iframe-адрес', () => {
    expect(vkEmbedUrl('https://m.vk.com/video1_2')).toBe(
      'https://vk.com/video_ext.php?oid=1&id=2',
    )
  })
  // Причина (промт КАРМАНА #509): прежняя регулярка искала подстроку
  // 'vk.com/video' в ЛЮБОМ месте адреса, и ссылка с таким хвостом молча
  // превращалась в iframe-плеер ВКонтакте — то есть вела не туда, куда
  // обещала. Правило — «это ссылка на видео ВКонтакте», а не «в адресе есть
  // подстрока vk.com/video».
  it.each([
    'https://example.com/post/vk.com/video1_2',
    'https://evilvk.com/video1_2',
    'https://vk.com.evil.example/video1_2',
    'https://example.com/?ref=vk.com/video1_2',
  ])('чужой хост с подстрокой vk.com/video → null: %s', (url) => {
    expect(vkEmbedUrl(url)).toBeNull()
  })
})

// Ссылка в тексте новости — адрес проверяется (промт КАРМАНА #1115).
//
// Причина. Проверка адреса стояла только на границе доставки из ВК
// (`lib/ingest.ts::isHttpUrl`), а в `href` значение уходило как есть. В
// админке ссылку в тексте заводит редактор — и 'javascript:…' исполнился бы
// на нашем домене при клике по ссылке в новости.
const linkContent = (url: string) => ({
  root: {
    type: 'root',
    children: [
      {
        type: 'paragraph',
        children: [
          {
            type: 'link',
            fields: { url, newTab: true },
            children: [{ type: 'text', text: 'сюда' }],
          },
        ],
      },
    ],
  },
})

const renderLink = (url: string): string =>
  renderToStaticMarkup(createElement(RichText, { data: linkContent(url) }))

describe('ссылка в тексте новости', () => {
  it('обычная ссылка остаётся ссылкой', () => {
    expect(renderLink('https://example.com/статья')).toContain('href="https://example.com/')
  })

  it('javascript: не попадает в href — текст остаётся текстом', () => {
    const html = renderLink('javascript:alert(1)')
    expect(html).not.toContain('javascript:')
    expect(html).toContain('сюда')
  })

  it('протокол-относительный адрес — не ссылка (уход с сайта)', () => {
    expect(renderLink('//evil.example')).not.toContain('evil.example')
  })

  it('ссылка без адреса — не ссылка', () => {
    const html = renderLink('')
    expect(html).not.toContain('<a')
    expect(html).toContain('сюда')
  })

  it('плеер ВК — как было: адрес без схемы тоже разбирается', () => {
    // Правило плеера ВК строгое и своё (только vk.com/video…): оно разбирает
    // и адрес без схемы. Проверка общего правила не должна это ломать.
    const html = renderLink('vk.com/video-158787639_456239048')
    expect(html).toContain('video_ext.php?oid=-158787639&amp;id=456239048')
  })
})
