# Seed Audio 工具

音频节点和视频节点的顶部状态栏会多出一个「音频工具」下拉，里面：

- **音频分轨**：把一段音频拆成人声 / 背景音乐 / 音效，可只选其中几条；每一轨会在原节点旁边新建一个音频节点。
- **视频翻译**：选目标语言、是否增强人声、要不要输出配音视频和字幕；结果会新建音频节点、文本节点（字幕）和可选的新视频节点。

接口是火山方舟 Seed Audio 1.5：<https://console.volcengine.com/ark/region:cn-beijing/docs/seed-audio-1-5>

## 装完先做一件事

打开 **设置 → 集成 → 火山音频工具**，填入方舟 API Key。

- API Key 在 [方舟 API Key 管理](https://ark.volcengine.com/region:cn-beijing/apikey) 里创建。
- Key 只保存在你自己的设置里（跟随 `settings.json` / 云端配置）。
- 不填 Key 时点顶栏按钮会直接提示去哪里填，不会静默失败。

## 视频翻译的地址要求

方舟只接受**公网能访问的 http(s) 视频地址**。画布里本地上传的视频是内网地址，方舟下载不到。

两种办法：

1. 视频本身已经是公网地址（例如 Seedance 返回的临时链接），直接翻译。
2. 在设置里填「视频公网上传地址」：插件会把视频以 multipart 表单 POST 过去，读取返回 JSON 里的 `url`。

不填上传地址时，碰到本地视频会明确说明原因。

## 结果放在哪

| 操作 | 新建的节点 |
| --- | --- |
| 音频分轨 | 每条轨道一个音频节点（自动连线到原音频） |
| 视频翻译 | 音频节点（一定有）；勾选后还有配音视频、译文 / 原文字幕文本节点 |

产物都会存进画布资源库，节点上写 `resourceId` 与 `url`；字幕还会额外存一份 `.txt`。

## 已知限制

- 分轨音频最长 6 分钟、90 MB；单轨最长 6 分钟，多轨累计不超过 36 分钟。
- 视频翻译是同步请求，通常要十几分钟；请求超时上限 20 分钟。
- 翻配只接受中文 / 英语源视频。
- 字幕文本节点是纯文本，不带时间轴播放能力。

## 开发

```powershell
pnpm -C packages/plugins/plugin-seed-audio-tools test
pnpm -C packages/plugins/plugin-seed-audio-tools typecheck
pnpm -C packages/plugins/plugin-seed-audio-tools watch --backend http://127.0.0.1:8865
```
