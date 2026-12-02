/**
 * provider 原始调用记录（只读）。
 *
 *   GET /api/provider-calls?limit=50      → { ok, items: ProviderCallSummary[] }
 *   GET /api/provider-calls/:jobId        → { ok, record: ProviderCallRecord }
 *
 * 与 /api/history 同级：读不构成攻击面，不挂管理令牌。
 * 数据由 apps/server/src/providers/requestLog.ts 在任务执行时写入。
 */
import { Hono } from 'hono'
import type { ProviderCallLog } from '../providers/requestLog.js'

export function providerCallsRoutes(log: ProviderCallLog): Hono {
  const app = new Hono()

  app.get('/api/provider-calls', async (c) => {
    const raw = Number(c.req.query('limit') ?? 50)
    const limit = Number.isFinite(raw) ? Math.min(200, Math.max(1, Math.floor(raw))) : 50
    const items = await log.list(limit)
    return c.json({ ok: true, items })
  })

  app.get('/api/provider-calls/:jobId', async (c) => {
    const record = await log.read(c.req.param('jobId'))
    if (!record) return c.json({ ok: false, error: '没有这条记录' }, 404)
    return c.json({ ok: true, record })
  })

  return app
}
