import { beforeEach, describe, expect, it, vi } from 'vitest'

// Клик по баннеру: /api/banners/<id>/click.
//
// Ссылка баннера вводится редактором руками. Раньше она уходила в редирект как
// есть, а Next требует АБСОЛЮТНЫЙ URL: относительный путь ('/pages/reklama')
// ронял клик в 500 («URL is malformed») — то есть в самый обычный способ
// вписать ссылку на страницу портала.

const { findByID, update, logger } = vi.hoisted(() => ({
  findByID: vi.fn(),
  update: vi.fn(),
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}))

vi.mock('payload', () => ({
  getPayload: vi.fn(async () => ({ findByID, update, logger })),
}))
vi.mock('../../../../../payload.config', () => ({ default: {} }))

import { GET } from './route'

const click = async (link: string): Promise<Response> => {
  findByID.mockResolvedValue({ id: 1, link, clicks: 3 })
  update.mockResolvedValue({ id: 1 })
  return GET(new Request('https://portal.example/api/banners/1/click'), {
    params: Promise.resolve({ id: '1' }),
  })
}

describe('GET /api/banners/[id]/click', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('полный внешний адрес — редирект на него', async () => {
    const res = await click('https://example.test/aktsiya')

    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe('https://example.test/aktsiya')
  })

  it('путь от корня — редирект на сайт (раньше был 500)', async () => {
    const res = await click('/pages/reklama')

    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toMatch(/^https:\/\/[^/]+\/pages\/reklama$/)
  })

  it('непригодная ссылка — 404, а не редирект и не 500', async () => {
    for (const link of ['javascript:alert(1)', '//evil.example', '/\\evil.example', '']) {
      const res = await click(link)
      expect(res.status).toBe(404)
      expect(res.headers.get('location')).toBeNull()
    }
  })

  it('счётчик кликов инкрементируется, редирект не ломается', async () => {
    await click('/news')

    expect(update).toHaveBeenCalledTimes(1)
    expect(update.mock.calls[0][0].data).toEqual({ clicks: 4 })
  })

  it('несуществующий баннер — 404', async () => {
    findByID.mockRejectedValue(new Error('not found'))

    const res = await GET(new Request('https://portal.example/api/banners/9/click'), {
      params: Promise.resolve({ id: '9' }),
    })

    expect(res.status).toBe(404)
  })
})
