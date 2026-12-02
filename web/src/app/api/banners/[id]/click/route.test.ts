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
    // Payload на отсутствующий документ бросает NotFound (status 404) —
    // см. payload/dist/collections/operations/findByID.js.
    findByID.mockRejectedValue(Object.assign(new Error('Not Found'), { status: 404 }))

    const res = await GET(new Request('https://portal.example/api/banners/9/click'), {
      params: Promise.resolve({ id: '9' }),
    })

    expect(res.status).toBe(404)
  })

  it('сбой чтения — 500 и строка в журнале, а не «баннер не найден»', async () => {
    // Причина (промт КАРМАНА #725): внешний catch ловил ЛЮБУЮ ошибку и молча
    // отдавал 404 «not found» — без строки в журнале. То есть падение БД
    // (или дрейф схемы) было неотличимо от «баннера нет»: счётчик не рос, и
    // узнать о поломке можно было только глазами владельца. Ровно тот класс,
    // что в проекте уже описан в lib/withRetry.ts::degraded.
    findByID.mockRejectedValue(new Error('ECONNREFUSED 127.0.0.1:5432'))

    const res = await GET(new Request('https://portal.example/api/banners/9/click'), {
      params: Promise.resolve({ id: '9' }),
    })

    expect(res.status).toBe(500)
    expect(logger.error).toHaveBeenCalled()
    expect(update).not.toHaveBeenCalled()
  })

  it('неканоничный id — 404, и счётчик не накручивается', async () => {
    // Причина (промт КАРМАНА #446): id читался как `Number(id)`, а `Number`
    // принимает «1.0», «0x1», «1e0», « 1 » — то есть один и тот же баннер
    // отдавался по бесконечному числу адресов, и КАЖДЫЙ из них инкрементировал
    // счётчик кликов. Правило «число в адресе — каноничная запись целого» —
    // одно на проект (lib/canonicalNumber.ts).
    for (const id of ['1.0', '0x1', '1e0', ' 1 ', '+1', '01', '0', '-1', 'abc']) {
      findByID.mockResolvedValue({ id: 1, link: '/news', clicks: 3 })

      const res = await GET(new Request(`https://portal.example/api/banners/${id}/click`), {
        params: Promise.resolve({ id }),
      })

      expect(res.status, id).toBe(404)
      expect(res.headers.get('location'), id).toBeNull()
    }

    expect(update).not.toHaveBeenCalled()
    expect(findByID).not.toHaveBeenCalled()
  })

  it('два параллельных клика по одному баннеру не теряют обновление', async () => {
    // Причина (промт КАРМАНА #492): счётчик читался и записывался двумя
    // запросами — «прочитал N → записал N+1». Два параллельных клика читали
    // одно и то же N и оба писали N+1: одно обновление терялось, и счётчик
    // показывал меньше, чем было кликов. Теперь чтение и запись — в одной
    // критической секции по баннеру (lib/serial.ts).
    let clicks = 3
    findByID.mockImplementation(async () => ({ id: 1, link: '/news', clicks }))
    update.mockImplementation(async ({ data }: { data: { clicks: number } }) => {
      clicks = data.clicks
      return { id: 1 }
    })

    const [first, second] = await Promise.all([
      GET(new Request('https://portal.example/api/banners/1/click'), {
        params: Promise.resolve({ id: '1' }),
      }),
      GET(new Request('https://portal.example/api/banners/1/click'), {
        params: Promise.resolve({ id: '1' }),
      }),
    ])

    expect(first.status).toBe(302)
    expect(second.status).toBe(302)
    expect(update).toHaveBeenCalledTimes(2)
    expect(clicks).toBe(5)
  })
})
