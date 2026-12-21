import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, describe, test } from 'orca/testing'
import { buildObsidianOpenUri, openConfiguredObsidianPlan } from './obsidian-opener'

describe('obsidian-opener', () => {
  test('builds encoded obsidian://open URI and invokes macOS open only for allowlisted configured file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'mc-obs-open-'))
    const planFile = join(dir, '工作与生活待办计划.md')
    const otherFile = join(dir, 'other.md')
    try {
      await writeFile(planFile, '# test\n', 'utf8')
      await writeFile(otherFile, '# other\n', 'utf8')

      const calls: { bin: string; args: readonly string[] }[] = []
      const okRes = await openConfiguredObsidianPlan(planFile, planFile, {
        platform: 'darwin',
        execOpen: async (bin, args) => {
          calls.push({ bin, args })
        }
      })

      assert.equal(okRes.ok, true)
      assert.equal(okRes.method, 'obsidian-uri')
      assert.equal(calls.length, 1)
      assert.equal(calls[0].bin, '/usr/bin/open')
      assert.equal(calls[0].args[0], buildObsidianOpenUri(okRes.resolvedPath!))

      // Reject any requestedPath outside the single configured plan file
      const blocked = await openConfiguredObsidianPlan(planFile, otherFile, {
        platform: 'darwin',
        execOpen: async () => {
          throw new Error('should not execute')
        }
      })
      assert.equal(blocked.ok, false)
      assert.equal(blocked.method, 'fallback')
      assert.ok(blocked.error && blocked.error.includes('白名单'))
    } finally {
      await rm(planFile, { force: true })
      await rm(otherFile, { force: true })
      await rm(dir, { recursive: true, force: true })
    }
  })

  test('returns honest fallback on empty config, non-md file, non-darwin platform, or exec failure', async () => {
    const emptyRes = await openConfiguredObsidianPlan('')
    assert.equal(emptyRes.ok, false)
    assert.equal(emptyRes.method, 'fallback')

    const dir = await mkdtemp(join(tmpdir(), 'mc-obs-fb-'))
    const planFile = join(dir, 'plan.md')
    const txtFile = join(dir, 'plan.txt')
    try {
      await writeFile(planFile, '# plan\n', 'utf8')
      await writeFile(txtFile, 'plain\n', 'utf8')

      const nonMd = await openConfiguredObsidianPlan(txtFile, undefined, {
        platform: 'darwin',
        execOpen: async () => {}
      })
      assert.equal(nonMd.ok, false)

      const linuxRes = await openConfiguredObsidianPlan(planFile, undefined, {
        platform: 'linux',
        execOpen: async () => {}
      })
      assert.equal(linuxRes.ok, false)
      assert.equal(linuxRes.method, 'fallback')

      const failRes = await openConfiguredObsidianPlan(planFile, undefined, {
        platform: 'darwin',
        execOpen: async () => {
          throw new Error('LSOpenURLsWithRole failed')
        }
      })
      assert.equal(failRes.ok, false)
      assert.equal(failRes.method, 'fallback')
      assert.ok(failRes.resolvedPath)
      assert.ok(failRes.error && failRes.error.includes('LSOpenURLsWithRole'))
    } finally {
      await rm(planFile, { force: true })
      await rm(txtFile, { force: true })
      await rm(dir, { recursive: true, force: true })
    }
  })
})
