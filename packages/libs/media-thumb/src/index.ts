/**
 * @plume-canvas/media-thumb —— 图片 / 视频缩略图的共享纯逻辑（零 Vue / 零 DOM）。
 *
 * 只放「与具体媒体解码/渲染无关」的规则：档位配置与判定、等比装框、
 * 引用名哈希与长度收口、objectURL 所有权记录。解码、绘制、上传留给各插件。
 */
export * from './types'
export * from './fit'
export * from './tiers'
export * from './refKey'
export * from './ownedUrls'
