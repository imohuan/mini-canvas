/**
 * 审批答复的入参校验。
 *
 * 这是**放行开关**：只有明确的 allow / deny 才算数。缺字段、拼错、空 body
 * 都不能默认变 allow —— 那等于任何请求都能绕过审批。
 */
export function parseApprovalDecision(body: unknown): 'allow' | 'deny' | undefined {
  if (!body || typeof body !== 'object') return undefined
  const raw = (body as { decision?: unknown }).decision
  return raw === 'allow' || raw === 'deny' ? raw : undefined
}
