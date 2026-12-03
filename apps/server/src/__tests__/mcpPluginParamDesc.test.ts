/**
 * 插件工具的**参数说明**必须一路走到 MCP 的 tools/list（Agent 面板悬停时就读这份）。
 *
 * 真出过的问题：`ctx.mcp.tool` 的声明里只有「参数名 → 类型」，插件作者写不了参数说明，
 * 悬停卡片于是出现一半参数有说明、一半光秃秃。补上说明能力后要钉住**转换链**：
 * 声明 → zod `.describe()` → SDK 的 inputSchema（JSON Schema 的 properties.*.description）。
 * 只断言声明接受新写法、不断言最终 schema，等于没接线。
 */
import { describe, it, expect } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createCanvasMcpServer } from '../mcp/server'
import { CanvasDocument } from '../mcp/canvasDoc'
import { CanvasStore } from '../store/canvasStore'
import { CanvasResourceStore } from '../store/canvasResources'
import { toJsonSchemaCompat } from '@modelcontextprotocol/sdk/server/zod-json-schema-compat.js'

describe('插件 MCP 工具的参数说明', () => {
  it('{ type, description } 写法的说明会进 tools/list 的 inputSchema', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mcp-param-desc-'))
    try {
      const doc = new CanvasDocument(new CanvasStore(dir), new CanvasResourceStore(dir))
      const server = createCanvasMcpServer(doc, undefined, undefined, [
        {
          name: 'demo_param_desc',
          description: '演示参数说明',
          input: {
            plain: 'string',
            explained: { type: 'number', description: '跑几次' },
          },
          required: ['explained'],
          handler: () => ({ ok: true }),
        },
      ])
      const tools = (server as unknown as {
        _registeredTools?: Record<string, { inputSchema?: unknown }>
      })._registeredTools ?? {}
      // SDK 的这个转换器只收「对象 schema」；测试里从内部表取出来是 unknown，类型层面断言一下
      const schema = toJsonSchemaCompat(tools.demo_param_desc?.inputSchema as never) as {
        properties?: Record<string, { description?: string; type?: string }>
        required?: string[]
      }
      expect(schema.properties?.explained).toMatchObject({ type: 'number', description: '跑几次' })
      // 老写法（只给类型）仍然能注册，只是没有说明
      expect(schema.properties?.plain).toMatchObject({ type: 'string' })
      expect(schema.properties?.plain?.description).toBeUndefined()
      expect(schema.required).toEqual(['explained'])
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
})
