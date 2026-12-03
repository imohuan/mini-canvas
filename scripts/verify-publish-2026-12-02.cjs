/**
 * verify-publish-2026-12-02 —— 发完核对：npm 上存在刚发的版本，且入口指向真实产物。
 */
const TARGETS = [
  ['@plume-canvas/canvas-data', '0.1.4'],
  ['@plume-canvas/canvas-render', '0.1.4'],
  ['@plume-canvas/ui-kit', '0.1.1'],
  ['@plume-canvas/plugin-agent', '0.1.14'],
  ['@plume-canvas/plugin-bottom-bar', '0.1.16'],
  ['@plume-canvas/plugin-clipboard', '0.1.8'],
  ['@plume-canvas/plugin-cloud-client', '0.1.6'],
  ['@plume-canvas/plugin-cursor-effect', '0.1.3'],
  ['@plume-canvas/plugin-demo-kit', '0.1.2'],
  ['@plume-canvas/plugin-file-drop', '0.1.5'],
  ['@plume-canvas/plugin-image-grid-split', '0.1.6'],
  ['@plume-canvas/plugin-manager', '0.1.31'],
  ['@plume-canvas/plugin-node-3d-preview', '0.1.6'],
  ['@plume-canvas/plugin-node-audio', '0.1.8'],
  ['@plume-canvas/plugin-node-find', '0.0.2'],
  ['@plume-canvas/plugin-node-image', '0.1.8'],
  ['@plume-canvas/plugin-node-image-compare', '0.0.2'],
  ['@plume-canvas/plugin-node-rotate', '0.1.6'],
  ['@plume-canvas/plugin-node-ui', '0.1.26'],
  ['@plume-canvas/plugin-node-video', '0.1.9'],
  ['@plume-canvas/plugin-style-library', '0.1.7'],
  ['@plume-canvas/web', '0.1.10'],
  ['@plume-canvas/server', '0.1.31'],
]

const main = async () => {
  let bad = 0
  for (const [name, version] of TARGETS) {
    const packument = await (
      await fetch('https://registry.npmjs.org/' + name + '?' + Date.now(), { cache: 'no-store' })
    ).json()
    const versionDoc = packument.versions?.[version]
    if (!versionDoc) {
      console.log('FAIL ' + name + '@' + version + '  版本不存在，live=' + packument['dist-tags']?.latest)
      bad++
      continue
    }
    const latest = packument['dist-tags']?.latest
    const mainField = versionDoc.main || ''
    const problem = []
    if (latest !== version) problem.push('latest=' + latest)
    if (/\/src\//.test(mainField)) problem.push('main 指向源码 ' + mainField)
    if (!mainField) problem.push('缺 main')
    if (/workspace:/.test(JSON.stringify(versionDoc.dependencies || {}))) problem.push('残留 workspace:*')
    if (name.startsWith('@plume-canvas/plugin-') && (versionDoc.dependencies || {})['@plume-canvas/kernel'])
      problem.push('插件包残留内部依赖')
    console.log((problem.length ? 'WARN ' : 'OK   ') + name + '@' + version + '  live=' + latest + '  main=' + mainField +
      (problem.length ? '  :: ' + problem.join(' / ') : ''))
    if (problem.length) bad++
  }
  console.log('\n问题数：' + bad)
  if (bad) process.exit(1)
}

main()
