import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { isAllowedReadOnlyArgs, normalizeChatTitleInput, OrcaCliReadOnlyRunner } from './cli-runner'
import { cleanGeneratedTitle, generateChineseChatTitle, pickChatModelId } from './title-generator'

describe('title-generator', () => {
  it('cleans thinking blocks, prefixes, quotes, and trailing punctuation', () => {
    assert.equal(
      cleanGeneratedTitle('<think>先总结一下</think>\n标题：「修复加载状态并增加时间戳。」'),
      '修复加载状态并增加时间戳'
    )
    assert.equal(cleanGeneratedTitle('  "优化商城支付流程"  '), '优化商城支付流程')
    assert.equal(cleanGeneratedTitle(''), '')
  })

  it('prefers lightweight local chat models over huge 35B models', () => {
    const picked = pickChatModelId({
      data: [
        { id: 'text-embedding-nomic-embed-text-v1.5' },
        { id: 'qwen4-35b-a3b-mlx' },
        { id: 'qwen/qwen3-4b' }
      ]
    })
    assert.equal(picked, 'qwen/qwen3-4b')
  })

  it('picks non-embedding local LM Studio model and returns Chinese title', async () => {
    const calls: string[] = []
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input)
      calls.push(`${init?.method || 'GET'} ${url}`)
      if (url.endsWith('/v1/models')) {
        return new Response(
          JSON.stringify({
            data: [
              { id: 'text-embedding-nomic-embed-text-v1.5' },
              { id: 'qwen4-35b-a3b-mlx' }
            ]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      const body = JSON.parse(String(init?.body || '{}'))
      assert.equal(body.model, 'qwen4-35b-a3b-mlx')
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '修复加载态并补充时间戳' } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    }

    const res = await generateChineseChatTitle(
      {
        project: '星海商城',
        currentTitle: 'Fix Loading State And Add Timestamps',
        prompt: '把加载状态修一下，然后加上时间戳'
      },
      { fetchImpl: mockFetch }
    )
    assert.equal(res.ok, true)
    assert.equal(res.title, '修复加载态并补充时间戳')
    assert.equal(res.model, 'qwen4-35b-a3b-mlx')
    assert.equal(calls.length, 2)
  })

  it('returns clear error when local LM Studio is unreachable', async () => {
    const mockFetch: typeof fetch = async () => {
      throw new Error('ECONNREFUSED')
    }
    const res = await generateChineseChatTitle(
      { project: '星海商城', currentTitle: 'Fix Loading State' },
      { fetchImpl: mockFetch }
    )
    assert.equal(res.ok, false)
    assert.match(res.error || '', /LM Studio/)
  })
})

describe('chat rename cli allowlist', () => {
  it('allows strictly shaped orca chat rename commands and rejects bad args', () => {
    const sid = '11111111-2222-3333-4444-555555555555'
    assert.equal(
      isAllowedReadOnlyArgs(['chat', 'rename', '--session', sid, '--name', '修复加载态', '--json']),
      true
    )
    assert.equal(
      isAllowedReadOnlyArgs(['chat', 'rename', '--session', sid, '--name', '   ', '--json']),
      false
    )
    assert.equal(
      isAllowedReadOnlyArgs(['chat', 'rename', '--session', '--bad', '--name', '新名称', '--json']),
      false
    )
    assert.equal(normalizeChatTitleInput('  修复\n加载态\t时间戳  '), '修复 加载态 时间戳')
  })

  it('invokes orca chat rename with bare uuid and normalized title', async () => {
    const seen: string[][] = []
    const runner = new OrcaCliReadOnlyRunner({
      binaryPath: '/usr/local/bin/orca',
      execImpl: async (_file, args) => {
        seen.push([...args])
        return { stdout: JSON.stringify({ ok: true }), stderr: '' }
      }
    })
    const sid = '11111111-2222-3333-4444-555555555555'
    await runner.renameProjectChat(`orca_session_id:${sid}`, '  修复加载态  ')
    assert.deepEqual(seen, [['chat', 'rename', '--session', sid, '--name', '修复加载态', '--json']])
  })
})
