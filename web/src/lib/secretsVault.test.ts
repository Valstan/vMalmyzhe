import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ensureSecret, resetVaultCooldown } from './secretsVault'

const NAME = 'ESA_CLIENT_SECRET_PORTAL'
const base = () => ({
  SECRETS_TOKEN: 'room-token',
  SECRETS_VAULT_URL: 'https://vault.example',
}) as Record<string, string | undefined>

const okResponse = (secrets: Record<string, unknown>) =>
  ({ ok: true, status: 200, json: async () => ({ secrets }) }) as unknown as Response

const noSleep = async (): Promise<void> => {}

beforeEach(() => {
  resetVaultCooldown()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('ensureSecret — норма', () => {
  it('значение уже в окружении → ноль сетевых вызовов', async () => {
    const fetchImpl = vi.fn()
    const env = { ...base(), [NAME]: 'local' }
    const r = await ensureSecret(NAME, { env, fetchImpl: fetchImpl as unknown as typeof fetch })
    expect(r).toEqual({ ok: true, reason: 'already-present', ignored: [] })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('нет в окружении → тянет из комнаты и кладёт в env', async () => {
    const env = base()
    const fetchImpl = vi.fn(async (_url: string) => okResponse({ [NAME]: 'from-room' }))
    const r = await ensureSecret(NAME, { env, fetchImpl: fetchImpl as unknown as typeof fetch })
    expect(r.ok).toBe(true)
    expect(r.reason).toBe('pulled')
    expect(env[NAME]).toBe('from-room')
    const url = fetchImpl.mock.calls[0]![0] as string
    expect(url).toBe(`https://vault.example/api/secrets?key=${NAME}`)
  })

  it('пустое значение в окружении — «не задано»: секрет тянется из комнаты', async () => {
    // Причина (промт КАРМАНА #1096). Правило «значение задано» было написано
    // в этой функции ДВАЖДЫ и по-разному: «уже на месте» — по факту наличия
    // (`env[name]`), а «локальное сильнее пришедшего» — по факту определённости
    // (`env[key] !== undefined`). Пустое значение (переменная объявлена, но
    // значения нет — обычное дело в prod-env) проходило первую проверку
    // («значения нет → тянем») и проваливало вторую («systemd сильнее → не
    // трогаем»): результат до-тяга ОТБРАСЫВАЛИ, а причину отказа называли
    // «not-in-room» — хотя комната значение вернула. Итог: вход в портал
    // оставался выключенным, и единственный след — вводящая в заблуждение
    // строка в журнале.
    //
    // Канон проекта: пустое или пробельное значение — «не задано»
    // (esa/app/config.py::_env — так же читается и имя сессионной cookie).
    const env = { ...base(), [NAME]: '' }
    const fetchImpl = vi.fn(async (_url: string) => okResponse({ [NAME]: 'from-room' }))
    const r = await ensureSecret(NAME, { env, fetchImpl: fetchImpl as unknown as typeof fetch })
    expect(r.ok).toBe(true)
    expect(r.reason).toBe('pulled')
    expect(env[NAME]).toBe('from-room')
  })

  it('пробельное значение в окружении — тоже «не задано»', async () => {
    const env = { ...base(), [NAME]: '   ' }
    const fetchImpl = vi.fn(async (_url: string) => okResponse({ [NAME]: 'from-room' }))
    const r = await ensureSecret(NAME, { env, fetchImpl: fetchImpl as unknown as typeof fetch })
    expect(r.ok).toBe(true)
    expect(env[NAME]).toBe('from-room')
  })

  it('полный адрес метода в SECRETS_VAULT_URL не удваивается', async () => {
    const env = { ...base(), SECRETS_VAULT_URL: 'https://vault.example/api/secrets' }
    const fetchImpl = vi.fn(async (_url: string) => okResponse({ [NAME]: 'v' }))
    await ensureSecret(NAME, { env, fetchImpl: fetchImpl as unknown as typeof fetch })
    expect(fetchImpl.mock.calls[0]![0]).toBe(`https://vault.example/api/secrets?key=${NAME}`)
  })
})

// Мутационная приёмка allowlist (#114): без этого прогона allowlist — декорация.
describe('ensureSecret — негативный прогон allowlist', () => {
  it('чужие ключи из комнаты в окружение НЕ попадают и логируются поимённо', async () => {
    const env = base()
    const fetchImpl = vi.fn(async () =>
      okResponse({
        [NAME]: 'ok',
        NODE_OPTIONS: '--require /tmp/pwn.js',
        LD_PRELOAD: '/tmp/pwn.so',
        DATABASE_URI: 'postgres://attacker/db',
      }),
    )
    const r = await ensureSecret(NAME, { env, fetchImpl: fetchImpl as unknown as typeof fetch })
    expect(r.ok).toBe(true)
    expect(env[NAME]).toBe('ok')
    expect(env.NODE_OPTIONS).toBeUndefined()
    expect(env.LD_PRELOAD).toBeUndefined()
    expect(env.DATABASE_URI).toBeUndefined()
    expect(r.ignored.sort()).toEqual(['DATABASE_URI', 'LD_PRELOAD', 'NODE_OPTIONS'])
  })

  it('bootstrap-конфиг клиента из комнаты не принимается никогда (свойство 6)', async () => {
    const env = base()
    const fetchImpl = vi.fn(async () =>
      okResponse({
        [NAME]: 'ok',
        SECRETS_TOKEN: 'stolen',
        SECRETS_VAULT_URL: 'https://evil.example',
      }),
    )
    const r = await ensureSecret(NAME, { env, fetchImpl: fetchImpl as unknown as typeof fetch })
    expect(env.SECRETS_TOKEN).toBe('room-token')
    expect(env.SECRETS_VAULT_URL).toBe('https://vault.example')
    expect(r.ignored.sort()).toEqual(['SECRETS_TOKEN', 'SECRETS_VAULT_URL'])
  })

  it('имя вне allowlist не тянется вовсе', async () => {
    const fetchImpl = vi.fn()
    const r = await ensureSecret('SOME_OTHER_KEY', {
      env: base(),
      fetchImpl: fetchImpl as unknown as typeof fetch,
    })
    expect(r.reason).toBe('not-accepted')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('локальное значение сильнее пришедшего (свойство 3)', async () => {
    const env = { ...base(), OTHER: 'local' } as Record<string, string | undefined>
    const fetchImpl = vi.fn(async () => okResponse({ [NAME]: 'v', OTHER: 'from-room' }))
    await ensureSecret(NAME, { env, fetchImpl: fetchImpl as unknown as typeof fetch })
    expect(env.OTHER).toBe('local')
  })
})

describe('ensureSecret — отказы и повторы', () => {
  it('нет токена / нет URL → best-effort, без сети', async () => {
    const fetchImpl = vi.fn()
    const f = fetchImpl as unknown as typeof fetch
    expect((await ensureSecret(NAME, { env: { SECRETS_VAULT_URL: 'https://v' }, fetchImpl: f })).reason).toBe('no-token')
    expect((await ensureSecret(NAME, { env: { SECRETS_TOKEN: 't' }, fetchImpl: f })).reason).toBe('no-vault-url')
    expect(
      (await ensureSecret(NAME, { env: { SECRETS_TOKEN: 't', SECRETS_VAULT_URL: 'не-url' }, fetchImpl: f })).reason,
    ).toBe('no-vault-url')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('пробельный токен — «не задан»: до-тяга нет, причина — no-token', async () => {
    // Причина (промт КАРМАНА #1134). Токен читался по факту наличия (`!token`),
    // а канон проекта (lib/envValue.ts) — пустое или ПРОБЕЛЬНОЕ значение «не
    // задано». Пробельный токен считался заданным: до-тяг шёл в комнату три
    // раза (таймаут 5 секунд на попытку) — то есть публичный вход висел около
    // 15 секунд, и причина в журнале была неверной («до-тяг не удался» вместо
    // «токен не задан»).
    const env = { ...base(), SECRETS_TOKEN: '   ' }
    const fetchImpl = vi.fn()
    const r = await ensureSecret(NAME, { env, fetchImpl: fetchImpl as unknown as typeof fetch })

    expect(r.reason).toBe('no-token')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('пробельный адрес комнаты — «не задан»: причина — no-vault-url', async () => {
    // Тот же класс для адреса: пробельное значение — не адрес. Причина в
    // журнале тоже называет свой факт: «не задан», а не «не разбирается».
    const env = { ...base(), SECRETS_VAULT_URL: '   ' }
    const fetchImpl = vi.fn()
    const r = await ensureSecret(NAME, { env, fetchImpl: fetchImpl as unknown as typeof fetch })

    expect(r.reason).toBe('no-vault-url')
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('SECRETS_VAULT_URL не задан'))
  })

  it('сетевой сбой → ровно 3 попытки, потом fetch-failed', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error('ECONNREFUSED')
    })
    const r = await ensureSecret(NAME, {
      env: base(),
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleep: noSleep,
    })
    expect(r.reason).toBe('fetch-failed')
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })

  it('404 — grant не виден, повторять нечего: одна попытка', async () => {
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 404 }) as unknown as Response)
    const r = await ensureSecret(NAME, {
      env: base(),
      fetchImpl: fetchImpl as unknown as typeof fetch,
      sleep: noSleep,
    })
    expect(r.reason).toBe('not-in-room')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('200 без нужного ключа → not-in-room', async () => {
    const fetchImpl = vi.fn(async () => okResponse({}))
    const r = await ensureSecret(NAME, { env: base(), fetchImpl: fetchImpl as unknown as typeof fetch })
    expect(r.reason).toBe('not-in-room')
  })

  it('пробельное значение из комнаты — «не задано»: это не секрет, а отказ', async () => {
    // Причина (промт КАРМАНА #1311). Правило «значение задано?» спрашивалось
    // здесь своими словами («значение есть» — `!value`), а канон проекта
    // (`lib/envValue.ts::isEnvValueSet`) — пустое или ПРОБЕЛЬНОЕ значение «не
    // задано». То есть копия правила разошлась с каноном: комната, отдавшая
    // «секрет» из одних пробелов, считалась выдавшей секрет.
    //
    // Что из этого следует на живом портале. «Успех» снимает кулдаун
    // (`lastAttemptAt.delete`), то есть следующий запрос снова идёт в комнату
    // — без пауз между попытками, — а секрет в окружении пробельный, то есть
    // по канону его как нет (`getEsaConfig` его не увидит). Итог: вход выключен,
    // а до-тяг ходит в комнату на КАЖДЫЙ запрос к `/api/auth/*` — то есть
    // «вход не настроен» выглядел как «вход сломан», и комната получала
    // запрос за запросом.
    const env = base()
    const fetchImpl = vi.fn(async (_url: string) => okResponse({ [NAME]: '   ' }))
    const r = await ensureSecret(NAME, { env, fetchImpl: fetchImpl as unknown as typeof fetch })

    expect(r.ok).toBe(false)
    expect(r.reason).toBe('not-in-room')
    expect(env[NAME]).toBeUndefined()
  })

  it('пробельное значение из комнаты — кулдаун НЕ снимается: в комнату не ходим заново', async () => {
    // Продолжение предыдущего. Пока до-тяг выглядел успехом, он снимал
    // кулдаун, и комната опрашивалась на каждый запрос. Теперь «секрета нет» —
    // это отказ, а отказ кулдаун не снимает: в окне повторно не идём.
    const env = base()
    const fetchImpl = vi.fn(async (_url: string) => okResponse({ [NAME]: '   ' }))
    const f = fetchImpl as unknown as typeof fetch

    await ensureSecret(NAME, { env, fetchImpl: f })
    expect(fetchImpl).toHaveBeenCalledTimes(1)

    const second = await ensureSecret(NAME, { env, fetchImpl: f })
    expect(second.reason).toBe('cooldown')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('кулдаун 5 минут: второй заход в окне в комнату не идёт, после окна идёт', async () => {
    const fetchImpl = vi.fn(async () => okResponse({}))
    const f = fetchImpl as unknown as typeof fetch
    let t = 1_000_000
    const now = () => t
    await ensureSecret(NAME, { env: base(), fetchImpl: f, now, sleep: noSleep })
    expect(fetchImpl).toHaveBeenCalledTimes(1)

    t += 4 * 60_000
    expect((await ensureSecret(NAME, { env: base(), fetchImpl: f, now, sleep: noSleep })).reason).toBe('cooldown')
    expect(fetchImpl).toHaveBeenCalledTimes(1)

    t += 2 * 60_000
    await ensureSecret(NAME, { env: base(), fetchImpl: f, now, sleep: noSleep })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('успех снимает кулдаун — ротация не ждёт 5 минут', async () => {
    const env = base()
    const fetchImpl = vi.fn(async () => okResponse({ [NAME]: 'v1' }))
    const f = fetchImpl as unknown as typeof fetch
    const now = () => 5_000_000
    await ensureSecret(NAME, { env, fetchImpl: f, now, sleep: noSleep })
    delete env[NAME] // как будто значение сбросили и тянем заново
    await ensureSecret(NAME, { env, fetchImpl: f, now, sleep: noSleep })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })
})
