/**
 * actions 路由 —— 把后台的动作清单交给前端。
 *
 * 契约：
 *   GET /api/actions[?ifVersion=N] → { ok, version, actions: ActionDef[] }
 *
 * 前端的模型下拉列的就是 `actions`。**后台加一个 provider，前端自动多一项** ——
 * 前端一行不用改、插件也不用重装，这才是"后台是真身"的完整形态。
 *
 * `ifVersion`：前端带上上次拿到的版本号。没变就只回 `{ ok, version, changed: false }`，
 * 省掉整份清单的搬运 —— 前端每隔几秒问一次也不心疼。
 */
import { Hono } from 'hono'
import type { ProviderRegistry } from '../providers/registry.js'
import type { Provider } from '../providers/types.js'

export interface ActionProviderSource {
  origin: 'user' | 'plugin' | 'builtin'
  file?: string
  owner?: { kind: 'plugin'; id: string; title?: string }
}

export function actionsRoutes(
  registry: ProviderRegistry,
  /** 宿主注入：按平台 id 查账号清单（拿不到就只有模型行，不出账号二级菜单） */
  accountsOf?: (providerId: string) => Array<{ id: string; name?: string; default?: boolean }>,
  /**
   * 宿主注入：按平台 id 查被用户关掉的模型（动作 id）。
   *
   * 关掉的模型**不再下发给前端**，于是底栏的模型下拉里就没有它了（用户口径 2026-11-20）。
   * 拿不到这个函数 = 一个都不关，行为与旧版一致。
   */
  disabledModelsOf?: (providerId: string) => string[],
  /**
   * 宿主注入：按平台 id 查来源（数据目录 / 插件自带 / 随包自带）。
   *
   * 底栏模型菜单要能说清「这个 provider 是谁带来的」——尤其同一个模型名
   * 可能来自不同插件时，只看模型名分不清。
   */
  sourceOf?: (providerId: string) => ActionProviderSource | undefined,
): Hono {
  const app = new Hono()

  /**
   * 把「所属平台的图标」贴到每条动作上。
   *
   * 为什么在后台做：前端只拿得到动作清单，拿不到 provider 对象；
   * 而图标兜底需要「动作没写 → 用它所属平台写的」这一层（用户口径 2026-11-10）。
   */
  const withProviderIcons = (): Array<Record<string, unknown>> => {
    const out: Array<Record<string, unknown>> = []
    for (const p of registry.listProviders() as Provider[]) {
      const icon = typeof p.icon === 'string' && p.icon.trim() !== '' ? p.icon : ''
      const source = sourceOf?.(p.id)
      // 账号清单（多账号时底栏要在模型行右侧出二级菜单；只有一个号就没什么可选）
      const accounts = accountsOf?.(p.id) ?? []
      const defaultAccount = accounts.find((a) => a.default)?.id ?? accounts[0]?.id ?? ''
      const disabled = new Set(disabledModelsOf?.(p.id) ?? [])
      for (const a of p.actions) {
        // 内部动作不下发（底栏 AI 按钮那类：只给前端代码按 id 下单，不进用户的模型下拉）
        if (a.internal === true) continue
        // 用户关掉的模型不下发：底栏不认识它，自然就不会显示
        if (disabled.has(a.id)) continue
        /**
         * 把「这条动作能不能取消」变成前端看得见的字段（用户 2026-11-10）。
         *
         * 函数没法过 JSON，所以这里只导出一个布尔：动作自己声明了 cancel、
         * 或者 provider 提供了平台级 cancel 才算能取消。前端据此决定画不画取消按钮 ——
         * 不能取消的动作就不该给用户一个点了没反应的按钮。
         */
        const cancellable = typeof a.cancel === 'function' || typeof p.cancel === 'function'
        /**
         * 这条动作要不要走「文案接口」（用户 2026-11-17）。
         *
         * provider 的 selectLabel / sendLabel 是函数，JSON 传不过去；
         * 前端只需要知道「该不该问后台要这段字」，真值由 /api/actions/labels 算。
         * 都为 false 时前端一个请求都不发。
         */
        const hasSelectLabel = typeof a.selectLabel === 'function'
        const hasSendLabel = typeof a.sendLabel === 'function'
        out.push({
          ...a,
          // 动作自带的执行函数不过线（前端不认识、也不该认识）
          submit: undefined,
          poll: undefined,
          cancel: undefined,
          resume: undefined,
          selectLabel: undefined,
          sendLabel: undefined,
          ...(hasSelectLabel ? { hasSelectLabel: true } : {}),
          ...(hasSendLabel ? { hasSendLabel: true } : {}),
          cancellable,
          ...(icon ? { providerIcon: icon } : {}),
          providerId: p.id,
          ...(p.title ? { providerTitle: p.title } : {}),
          ...(source
            ? {
                providerOrigin: source.origin,
                ...(source.file ? { providerFile: source.file } : {}),
                ...(source.owner ? { providerOwner: source.owner } : {}),
              }
            : {}),
          ...(accounts.length > 1
            ? {
                accounts: accounts.map((acc) => ({ id: acc.id, name: acc.name ?? acc.id })),
                defaultAccount,
              }
            : {}),
        })
      }
    }
    return out.sort(
      (x, y) =>
        (typeof x.order === 'number' ? x.order : Number.POSITIVE_INFINITY) -
        (typeof y.order === 'number' ? y.order : Number.POSITIVE_INFINITY),
    )
  }

  app.get('/api/actions', (c) => {
    const version = registry.contentVersion
    const ifVersion = c.req.query('ifVersion')
    // 版本没变 → 只回版本号（前端据此跳过重注册，避免无谓的重建）
    if (ifVersion !== undefined && Number(ifVersion) === version) {
      return c.json({ ok: true, version, changed: false, actions: [] })
    }
    return c.json({ ok: true, version, changed: true, actions: withProviderIcons() })
  })

  return app
}
