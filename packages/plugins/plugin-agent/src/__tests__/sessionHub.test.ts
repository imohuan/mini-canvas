import { describe, it, expect } from 'vitest'
import { isTranscriptPersisted, SessionHub } from '../server/agent/sessionHub.js'

describe('SSE 重连水位', () => {
  it('user_message 落转录后应推进 commitSeq，重连不重放', async () => {
    expect(isTranscriptPersisted({ type: 'user_message', text: 'hi' })).toBe(true)
    const hub = new SessionHub()
    await hub.start('canvas', 'session', {
      run: async function* () {
        yield { type: 'user_message', text: 'hi' } as any
        yield { type: 'notice', message: 'connecting' } as any
      },
    })
    expect(hub.commitSeq('canvas', 'session')).toBe(2)

    const received: number[] = []
    hub.subscribe('canvas', 'session', hub.commitSeq('canvas', 'session'), ({ seq }) => received.push(seq))
    expect(received.length).toBeGreaterThan(0)
  })
})
