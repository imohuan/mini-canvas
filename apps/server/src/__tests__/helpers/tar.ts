/**
 * 测试用的 tar 调用入口。
 *
 * 与生产解包（src/npm/tar.ts）共用同一套 GNU tar / bsdtar 兼容处理，
 * 避免测试在 Git Bash（GNU tar）下因为 Windows 盘符路径被当成远程归档而失败。
 */
export { runTar } from '../../npm/tar.js'
