/**
 * 插件配置与设置面板（左侧「集成 → 火山音频工具」）。
 *
 * 用户口径 2026-12-03：新插件要扩展音频与视频的顶部状态栏，下拉里提供「音频分轨」（可手动选轨道）
 * 和「视频翻译」（可同时出字幕），并且「设置界面中配置对应的 token」。
 *
 * 所以这里只有两组配置：方舟 API Key / 服务地址，以及视频翻译时可选的自建 TOS 上传。
 * token 是用户自己填的方舟 API Key，存在插件配置里（随 settings.json / 云端配置一起保存）。
 */
import type { ConfigSchema } from '@plume-canvas/plugin-sdk'

/** 设置面板里这一页的一级名（左导航项与正文分组都用它） */
export const SEED_AUDIO_NAV_ID = '火山音频工具'

export const ARK_DEFAULT_BASE = 'https://ark.cn-beijing.volces.com/api/v3'
export const ARK_DEFAULT_MODEL = 'doubao-seed-audio-1-5-261128'

/**
 * 设置键统一带 `seedAudio` 前缀：settings 表是所有插件共用的全局平面命名，
 * 泛化 key（`apiKey` / `baseUrl` / `model`）会和其它插件撞名（declareConfig 跳过后者）。
 */
export const SEED_AUDIO_SETTING_KEYS = {
  apiKey: 'seedAudioApiKey',
  baseUrl: 'seedAudioBaseUrl',
  model: 'seedAudioModel',
  tosUploadUrl: 'seedAudioTosUploadUrl',
  tosUploadToken: 'seedAudioTosUploadToken',
} as const

export const Config: ConfigSchema = {
  [SEED_AUDIO_SETTING_KEYS.apiKey]: {
    type: 'string',
    default: '',
    label: '方舟 API Key',
    group: SEED_AUDIO_NAV_ID,
    placeholder: '在方舟控制台「API Key 管理」里创建',
    description:
      '火山方舟的 API Key，调用 Seed Audio 1.5 要用它。只保存在你自己的设置里；' +
      '音频分轨和视频翻译都走这个 Key。',
  },
  [SEED_AUDIO_SETTING_KEYS.baseUrl]: {
    type: 'string',
    default: ARK_DEFAULT_BASE,
    label: '方舟服务地址',
    group: SEED_AUDIO_NAV_ID,
    placeholder: ARK_DEFAULT_BASE,
    description: '默认就是官方地址，一般不用改。改错了会连不上。',
  },
  [SEED_AUDIO_SETTING_KEYS.model]: {
    type: 'string',
    default: ARK_DEFAULT_MODEL,
    label: '模型 ID',
    group: SEED_AUDIO_NAV_ID,
    placeholder: ARK_DEFAULT_MODEL,
    description: '默认是 Seed Audio 1.5。开通了别的接入点时可以换成接入点 ID。',
  },
  [SEED_AUDIO_SETTING_KEYS.tosUploadUrl]: {
    type: 'string',
    default: '',
    label: '视频公网上传地址（可选）',
    group: SEED_AUDIO_NAV_ID,
    placeholder: 'https://your-domain.com/upload',
    description:
      '视频翻译只收公网能访问的视频地址。填了这一项，插件会先把本地视频 POST 到这里换一个公网地址；' +
      '返回 JSON 里的 url 字段会被使用。没有公网地址时留空，只有已经在线上的视频能翻译。',
  },
  [SEED_AUDIO_SETTING_KEYS.tosUploadToken]: {
    type: 'string',
    default: '',
    label: '上传服务 token（可选）',
    group: SEED_AUDIO_NAV_ID,
    placeholder: '留空则不带 Authorization',
    description: '会作为 Authorization: Bearer <token> 发给你填的上传地址。',
  },
}

