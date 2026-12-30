# 音频分轨与视频翻译

> 使用视角的节点入口说明见 [节点说明](/guide/nodes#视频与音频)；本篇讲插件的配置项、输出与限制。

## 这个插件能做到什么

装上后，音频节点和视频节点的顶部状态栏会多出一个 **音频工具** 按钮。点开：

- 音频节点 → **音频分轨**：选人声 / 背景音乐 / 音效，起几轨就多几个音频节点，自动连到原节点。
- 视频节点 → **视频翻译**：选目标语言（30 种）、人声增强档位、是否输出配音视频和字幕；结果同样新建节点。

接口来自火山方舟 Seed Audio 1.5，模型 ID 默认 `doubao-seed-audio-1-5-261128`。

发给方舟的参考音频 data URL 会按实际格式写成 `audio/wav` 或 `audio/mp3`，
避免方舟把 `audio/mpeg` 当成不支持的子类型。

## 设置

打开 **设置 → 集成 → 火山音频工具**：

| 配置项 | 必填 | 说明 |
| --- | --- | --- |
| 方舟 API Key | 是 | 在 [API Key 管理](https://ark.volcengine.com/region:cn-beijing/apikey) 创建。只保存在你的设置里 |
| 方舟服务地址 | 否 | 默认官方地址，一般不用改 |
| 模型 ID | 否 | 默认 Seed Audio 1.5，也可填接入点 ID |
| 视频公网上传地址 | 视频翻译需要时填 | 插件把本地视频 POST 过去，读返回 JSON 的 `url` |
| 上传服务 token | 否 | 作为 `Authorization: Bearer <token>` 发送 |

## 视频翻译为什么要公网地址

方舟只接受能自己下载的 `http(s)` 视频，画布本地的资源地址它访问不到。所以：

- 视频已经是公网链接（例如 Seedance 返回的临时地址）→ 直接翻译；
- 视频在本地 → 先在设置里填上传接口，插件会先上传换地址；
- 两样都没有 → 点「开始翻译」会说明原因，不会发一个注定失败的请求。

## 输出放哪

| 操作 | 新建的节点 |
| --- | --- |
| 分轨 | 每条轨道一个音频节点 |
| 翻译 | 音频节点；勾选后有配音视频、译文字幕、原文字幕（文本节点） |

产物存进画布资源库，节点写 `resourceId` 与 `url`；字幕另存一份 `.txt`。

## 限制

- 分轨：输入 2 秒～6 分钟、≤ 90 MB；单轨 ≤ 6 分钟，多轨累计 ≤ 36 分钟。
- 翻配：源视频只支持中文 / 英语；同步请求通常要十几分钟。
- 字幕是纯文本，不带随视频播放的高亮。

## 开发与调试

```powershell
pnpm -C packages/plugins/plugin-seed-audio-tools test
pnpm -C packages/plugins/plugin-seed-audio-tools watch --backend http://127.0.0.1:8865
```

源码：`packages/plugins/plugin-seed-audio-tools/`。顶栏入口在 `src/index.ts` 的
`ctx.slots.register('audio.topToolbar' / 'video.topToolbar')`（与内置按钮同一个外框），
下拉与两级菜单在 `src/SeedAudioToolsTopBar.vue`，请求与错误翻译在 `src/arkClient.ts`。
