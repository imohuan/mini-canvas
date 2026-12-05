# 技能清单格式

这里（`@plume-canvas/plugin-agent/schemas/`）是技能清单格式的唯一来源：

- `skills-registry.schema.json`：JSON Schema，定义清单能写哪些字段。
- `skills-registry.example.json`：可直接照着改的示例清单。

远程技能清单本身不放在本插件里。它放在独立的公开仓库中，这样新增技能不需要重新发布插件。

公开地址：

- 技能数据仓库：
  `https://github.com/imohuan/plume-canvas-skills`
- 远程清单：
  `https://raw.githubusercontent.com/imohuan/plume-canvas-skills/main/skills-registry.json`
- GitHub：
  `https://github.com/imohuan/mini-canvas/tree/main/packages/plugins/plugin-agent/schemas`
- Schema raw：
  `https://raw.githubusercontent.com/imohuan/mini-canvas/main/packages/plugins/plugin-agent/schemas/skills-registry.schema.json`
- 示例 raw：
  `https://raw.githubusercontent.com/imohuan/mini-canvas/main/packages/plugins/plugin-agent/schemas/skills-registry.example.json`
- npm 发布后：
  `https://unpkg.com/@plume-canvas/plugin-agent@latest/schemas/skills-registry.schema.json`

边界：

- Schema 跟着插件版本走，保证离线安装的插件也有校验定义。
- 技能作者清单放在
  [`imohuan/plume-canvas-skills`](https://github.com/imohuan/plume-canvas-skills)，
  Agent 默认拉取并缓存。
- 插件包不内置第三方技能文件。
