import { describe, it, expect } from 'vitest'
import { pendingUploadFields } from '../resourceRef'

describe('还没上传的本地地址', () => {
  it('认出 dataURL / blob（后台取不到这两种）', () => {
    expect(pendingUploadFields({ url: 'data:image/png;base64,AAA' })).toEqual(['url'])
    expect(pendingUploadFields({ url: 'blob:http://x/1' })).toEqual(['url'])
    expect(pendingUploadFields({ url: 'https://x/a.png' })).toEqual([])
    expect(pendingUploadFields({ url: '/api/canvases/default/resources/0123456789abcdef.png' })).toEqual([])
    expect(pendingUploadFields(undefined)).toEqual([])
  })

  it('统一字段 url 是唯一检查项（旧媒体字段不再参与）', () => {
    expect(pendingUploadFields({ url: 'data:image/png;base64,AAA' })).toEqual(['url'])
    expect(pendingUploadFields({ imageUrl: 'blob:http://x/1' })).toEqual([])
  })
})
