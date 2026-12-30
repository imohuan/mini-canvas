/**
 * videoThumbKey —— 视频帧图的**引用名规则**（通用哈希与长度收口在 @plume-canvas/media-thumb）。
 *
 * 名字形状：`vid-<源标识>-<参数>`（例如 `vid-c798226d6387af67-t2-t0x0`），
 * 参数里带上**档位与取帧时刻**：同一段视频在不同时刻定格，是两张不同的图。
 *
 * 视频节点的差异：云端派生资源走服务的「槽位」上传口，槽位 id 上限是 **64**
 * （见 cloud-server 的 isSafeSlotId）。名字超过 64 时本地 IndexedDB 还能存，
 * 云端却会被拒 —— 所以这里按云端上限收口，超长源名改用短哈希再试一次。
 */
import { hash32, makeMediaRef } from '@plume-canvas/media-thumb'

export { hash32, sourceKeyOf } from '@plume-canvas/media-thumb'

/** 名字总长上限（云端槽位 id 上限 64） */
export const MAX_REF_LENGTH = 64

/**
 * 拼一个引用名；参数缺失或超长 → undefined（调用方按「不缓存、直接生成」处理）。
 * 源名太长（长文件名 / 外链）时用 8 位确定性哈希代替源名 —— 仍是「同一源同名」。
 */
export function makeFrameRef(prefix: string, src: string, param: string): string | undefined {
  return makeMediaRef(prefix, src, param, { maxLength: MAX_REF_LENGTH, fallbackToShortHash: true })
}

/**
 * 定格帧的参数串：**档位 + 取帧时刻**。
 *
 * 时刻取两位小数就够（帧精度）；它进名字，所以「停下来看第 5 秒」与「第 7 秒」
 * 是两张不同的图，各自能命中缓存、互不覆盖。
 */
export function frameRefParam(tier: number, at: number): string {
  const safeAt = Number.isFinite(at) && at > 0 ? at : 0
  // 两位小数的时刻改写成整数毫秒段（`t1.25` → `t125`）：避开点号，名字仍在字符集内
  return 't' + tier + '-a' + Math.round(safeAt * 100)
}

/** 取景身份：同样影响帧图内容的源画面尺寸与裁剪框 */
export interface FrameRefIdentity {
  /** 生成时用来缩放的源画面尺寸（视频像素）；拿不到按 0 记 */
  frameWidth?: number
  frameHeight?: number
  /** 节点上的裁剪框；null / undefined = 整幅 */
  cropRect?: { x: number; y: number; width: number; height: number } | null
}

/** 帧图生成算法版本：取景 / 缩放规则一变就 +1，旧名字自动作废 */
export const FRAME_REF_VERSION = 2

/**
 * 帧图的参数串：**档位 + 取帧时刻 + 目标尺寸 + 质量 + 取景身份**。
 *
 * 尺寸必须进名字：它是「这份缓存的身份」里最容易漏、后果又最明显的一项 ——
 * 2026-10-15 用户实测：「我这边在配置中重新设置了最大宽高……它依然使用的是之前的图片」，
 * 就是因为名字只带档位与时刻，改尺寸后名字不变、一直命中旧图。
 *
 * 2026-10-30 又补两项（必须一起进身份）：
 * - **裁剪框**：同一时刻、同一尺寸，裁 A 区域与裁 B 区域是两张不同的图；
 * - **源画面尺寸**：缩放按它算，数据里的宽高变了也必须换一张。
 * 两项拼成短哈希附在末尾，既保证身份完整，又让名字保持在云端槽位的 64 字上限内。
 * 旧版本生成的名字没有 `v2`，于是历史上尺寸不对、取景不对的坏图不会被继续命中。
 */
export function frameRefParamFor(
  tier: number,
  at: number,
  width: number,
  height: number,
  quality: number,
  identity: FrameRefIdentity = {},
): string {
  const safeAt = Number.isFinite(at) && at > 0 ? at : 0
  const w = Number.isFinite(width) && width > 0 ? Math.round(width) : 0
  const h = Number.isFinite(height) && height > 0 ? Math.round(height) : 0
  const q = Number.isFinite(quality) && quality > 0 ? Math.round(quality * 100) : 0
  const fw = Number.isFinite(identity.frameWidth) && (identity.frameWidth ?? 0) > 0 ? Math.round(identity.frameWidth!) : 0
  const fh = Number.isFinite(identity.frameHeight) && (identity.frameHeight ?? 0) > 0 ? Math.round(identity.frameHeight!) : 0
  const c = identity.cropRect
  const crop =
    c && [c.x, c.y, c.width, c.height].every((v) => Number.isFinite(v)) && c.width > 0 && c.height > 0
      ? [c.x, c.y, c.width, c.height].map((v) => Math.round(v)).join('x')
      : 'full'
  // 取景身份压成 8 位哈希：名字可读部分仍保留档位/时刻/尺寸，排查时一眼能看懂；
  // 源尺寸与裁框则通过哈希参与身份，避免名字超过云端槽位上限。
  const digest = hash32([FRAME_REF_VERSION, fw, fh, crop].join('|'))
  // 时刻用整数毫秒段（避开点号：服务端槽位名只收 [A-Za-z0-9_-]）
  return 'v' + FRAME_REF_VERSION + 't' + tier + 'a' + Math.round(safeAt * 100) + 'w' + w + 'h' + h + 'q' + q + 'i' + digest
}
