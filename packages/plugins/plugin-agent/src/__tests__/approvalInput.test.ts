import { describe, expect, it } from 'vitest'
import { parseApprovalDecision } from '../server/agent/approvalInput.js'

describe('审批答复入参', () => {
  it('只接受明确的 allow / deny', () => {
    expect(parseApprovalDecision({ decision: 'allow' })).toBe('allow')
    expect(parseApprovalDecision({ decision: 'deny' })).toBe('deny')
  })

  it('缺字段 / 空 body / 拼错都不默认放行', () => {
    expect(parseApprovalDecision({})).toBeUndefined()
    expect(parseApprovalDecision(null)).toBeUndefined()
    expect(parseApprovalDecision(undefined)).toBeUndefined()
    expect(parseApprovalDecision({ decision: 'Allow' })).toBeUndefined()
    expect(parseApprovalDecision({ decision: 1 })).toBeUndefined()
  })
})
