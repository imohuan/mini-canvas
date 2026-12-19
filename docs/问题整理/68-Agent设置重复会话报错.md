# 68 · Agent 设置页重复显示「会话不存在」

- 状态：已完成
- 负责人：Codex
- 完成时间：2026-12-19

## 你的原话

你的 agent 插件这里有 2 个报错？？还有报错请使用 notify（上下文的哪一个）不要在 UI 中显示这个标签。

## 根因

1. 切换画布时 `setCanvasId()` 只改了 `state.canvasId`，没有清掉上一张画布的 `sessionId` 等会话状态。刷新时就会拿旧会话 id 去新画布查询，服务端返回 404「会话不存在」。
2. `AgentSettingsPage.vue` 和 `ModelsPage.vue` 都渲染同一个 `s.error`，所以一个错误会画成两条红框。

## 修改

- 切画布时断开旧事件流，并清空会话、转录、分页器、队列、目标、上下文用量等画布级状态；随后由 `refresh()` 按新画布恢复自己的会话。
- 设置页的共享错误统一监听 `s.error`，通过画布上下文的 `NotifyContract` 调用 `notify.error(message)` 显示右下角通知。
- 删除设置页及各子页里的共享错误红条；探测结果、表单字段自己的错误卡片保留。

## 验证

- `pnpm -C packages/plugins/plugin-agent test`：127 个文件、960 条测试全部通过。
- `pnpm -C packages/plugins/plugin-agent typecheck`：通过。
- `pnpm -C packages/plugins/plugin-agent build`：通过。
- Chrome：切到有会话的画布再切回空画布，设置页没有「会话不存在」；在「模型接入」点添加渠道后直接提交，只出现右下角通知「请先填渠道名」，页面内没有错误红条。

## 回归测试

- `packages/plugins/plugin-agent/src/__tests__/agentCanvasSwitch.test.ts`：从有会话画布切到空画布，不发旧会话请求、不残留旧转录。
- `packages/plugins/plugin-agent/src/__tests__/settingsUiConsistency.test.ts`：设置页共享错误必须走 `notify.error`，不能再渲染共享错误条。
