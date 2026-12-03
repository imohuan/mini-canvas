# 60 · 媒体地址统一为 `url`

- 状态：已完成
- 负责人：root
- 完成时间：2026-12-02

## 你的原话

> 关于这个 `mediaFieldFor` 有没有一种通用的方式，其实没有如此麻烦，就不能全部使用 url？？ 不需要加什么前缀？
>
> C
>
> 我不需要什么兼容，全部改为 C

## 要解决的问题

后台把生成产物写回节点时，要按节点类型查一张「类型 → 字段名」的表（`imageUrl` /
`videoUrl` / `audioUrl` / `uiOutputUrl`…）。新增一种节点类型（比如 3D 模型）就得改这张表，
前端、云端、任务脚本里还有好几份同源副本要一起改，很容易漏。

目标是：**所有媒体地址只用一个 `url` 字段**，删除旧的按类型分字段写法与兼容分支。

## 范围与位置

- 共享层：`packages/engine/canvas-data/src/resourceRefs.ts`、`resourceService.ts`
- 节点插件：image / video / audio / 3d-preview / image-compare / rotate / image-grid-split / node-ui
- 云端与对账：`packages/plugins/plugin-cloud-client/src/{keys,jobsWatcher,plugin,appliers,restore}.ts`
- 其他读取方：bottom-bar、agent、file-drop、clipboard、node-find、apps/web、apps/server
- 文档：`apps/docs/**` 与 AI 手册 `plugin-node-ui/src/guide.md`

## 现在 vs 期望

| | 现在 | 期望 |
| --- | --- | --- |
| 媒体地址字段 | 8 个：`imageUrl` / `videoUrl` / `audioUrl` / `uiOutputUrl` / `panoUrl` / `posterUrl` / `thumbUrl` / `maskUrl` | 1 个：`url` |
| 新增节点类型 | 要改 4 张「类型 → 字段」表 | 一行不用改 |
| 可视化的输出类型 | `uiOutputType` | `outputType` |

## 问题原因

- 状态：已确认
- 根因：字段名按媒体种类分开，是要在 `<img>` / `<video>` / `<audio>` 里各取各的。
  但节点长期只存 `resourceId`，地址本来就是「引用解析出来的投影」，字段名只是投影落点，
  对消费方没有额外信息（类型另有 `outputType` 或节点 `type` 可判）。

## 修改方案

- 共享层：`RESOURCE_URL_FIELDS` 收成 `['url']`；`mediaUrlFieldsOf` 恒返回 `['url']`；
  `resolveMediaSrc` 不再接字段名；新增 `mediaKindOfName` 按后缀认种类。
- 所有节点插件：写 `url`、读 `url`；可视化节点写 `outputType`；3D 预览不再理会 `panoUrl`。
- 后台 `taskManager.mediaFieldFor` 恒返回 `url`；任务脚本白名单改成 `url` / `outputType` /
  `resourceId` / 尺寸字段 / `text`。
- 云端恢复、对账、MCP、拖入、剪贴板、底栏、Agent 缩略图全部改读 `url`。
- 文档与 AI 手册同步更新，避免 AI 继续手写旧字段。
- 不写兼容分支：旧存档里的旧字段按你的要求不再识别。

## 验收标准

- [x] 仓库里（除历史迁移脚本）不再有按类型分字段的媒体地址表
- [x] `pnpm -C packages/engine/canvas-data test` 485 条全过
- [x] 各插件包、apps/web、apps/server 的 typecheck 全过
- [x] 插件测试：bottom-bar 587、node-image 143、node-video 299、node-ui 470、cloud-client 207、
      file-drop 49、3d-preview 105、image-compare 42、rotate 22、grid-split 94、find 10、
      clipboard 43、style-library 52 全过
- [x] 后台测试单独重跑全部通过（并行跑时的超时是临时目录/负载问题）
- [x] 浏览器实测：旧画布图片、视频帧图正常；新建音频节点并写入 `url` 后自动加载出时长

## 不能动

- 不改尺寸字段（`imageWidth` / `videoWidth` 等），它们仍按媒体种类分开。
- 不删 `apps/server/scripts/migrate-res-to-url.mjs`：它是历史迁移脚本，需要认识旧字段。

## 运行时注意事项

- 已安装的插件副本在 `<数据根>/plugins` 与随包 `apps/server/assets/plugins` 里，
  改完源码需要 `pnpm -C apps/server build:assets` 并重启后台才会生效。
- 旧画布上的旧字段不会自动迁移（按你的要求不做兼容）；需要的话重新生成一次即可。

## 图片

本问题没有图片。

## 执行记录

- 改动文件：约 170 个（共享层 2、插件 40+、apps/web 9、apps/server 10、文档 9、测试 60+）。
- 验证命令与结果：见上方验收标准；所有 typecheck 通过，测试除另行说明外全过。
- 完成时间：2026-12-02
