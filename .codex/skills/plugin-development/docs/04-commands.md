# 命令、菜单、快捷键

命令是「动作」的唯一正规入口：按钮、右键菜单、快捷键、MCP 都能调同一条。
同一件事不要「按钮里写一遍、命令里再写一遍」。

## 注册命令

```ts
ctx.commands.register({
  id: 'my-plugin:do-thing',
  title: '做一件事',
  keys: ['Ctrl+Shift+K'],        // 可选，宿主绑定
  run: async (_ctx, payload) => {
    const { nodeId } = (payload ?? {}) as { nodeId?: string }
    if (!nodeId) return false
    return true
  },
})
```

- id 全局唯一；同 id 再注册会抛错。
- `run` 的第二个起是 `payload`；约定传对象 `{ nodeId, ... }`。
- 返回 `false` / 抛错时，调用方（菜单）会当失败处理。
- 注册随插件卸载自动回收。

## 调用

```ts
ctx.get('canvas').runCommand('my-plugin:do-thing', { nodeId: props.id })
```

## 右键菜单 / 顶栏入口

按键与菜单的登记方式各插件不同，当前可用的稳定入口：

| 目的 | 做法 |
| --- | --- |
| 顶栏按钮 | 注册进 `*.topToolbar` 插槽；节点原本没顶栏才用 `ctx.nodes.attach`（docs/01） |
| 节点右键项 | 看 `packages/plugins/plugin-context-menu/` 的注册场，按它给的服务加条目 |
| 快捷键设置页 | `plugin-shortcut-manager` 读命令上的 `keys`，不用自己画 |

## 长任务与取消

- 浏览器侧长任务：自己持一个 `AbortController`，在按钮上提供「取消」。
- 走后台的任务：交给 `provider` 或后台插件路由（docs/06），不要在前端 `setInterval` 轮询一整天。

