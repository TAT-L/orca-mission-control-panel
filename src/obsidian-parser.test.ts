import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assert, describe, test } from 'orca/testing'
import { ObsidianReadOnlyReader, parseObsidianMasterPlanMarkdown } from './obsidian-parser'

const SAMPLE_MD = `---
type: dashboard
updated: 2026-12-13
---

# 🗂️ 工作与生活待办计划

## 🎯 本周聚焦（P0 · 最多 3 件）

- [ ] **云枢网关**：收口 \`tools/local-ai/\` 的 6 个未提交改动
- [x] **星海商城**：确认登录页重设计方向
- [ ] **内容工坊**：敲定「演示视频」发布时间

## 📌 项目主线规划与待办

### 1. 云枢网关（\`/Users/demo/code/nexus-api\`）
- **当前已核实状态（2026-12-13）**：
  - M1 本机实盘验收闭环，18/18 链接映射完成。
- **待办**：
  - [ ] 收口并提交 local-ai 6 个改动
  - [ ] 排查云端通知接口 230002

### 2. 星海商城独立项目（\`/Users/demo/code/starshop-web\`）
- **当前已核实状态（2026-12-12）**：
  - 主力 SaaS 重设计过审，分支干净未推。
- **待办**：
  - [ ] [待确认] 确定下一阶段主线

## 🗺️ 阶段进度总览

| 主线 | 当前阶段 | 近期关键节点 | 状态 |
| :--- | :--- | :--- | :---: |
| **云枢网关** | M1 验绿 | 收口代码与云端排查 | 🟢 里程碑达标 |
| **星海商城（starshop-web）** | SaaS 并行探索 | 明确下一里程碑 | 🟡 待拍板 |

## ⏳ 等待外部 / 阻塞项

| 事项 | 所属主线 | 卡点 / 等待对象 | 记录日期 |
| :--- | :--- | :--- | :---: |
| 云端通知 230002 | 云枢网关 | 12-12 起报错待排查 | 2026-12-13 |

## ✅ 已完成归档
- [x] 建立统一总控页（2026-12-12）
`

describe('obsidian-parser', () => {
  test('parses P0, tracks, stage table, blockers, and archive count', () => {
    const parsed = parseObsidianMasterPlanMarkdown(SAMPLE_MD, '/mock/plan.md')
    assert.equal(parsed.ok, true)
    assert.equal(parsed.p0Items.length, 3)
    assert.equal(parsed.p0Items[0].tag, '云枢网关')
    assert.equal(parsed.p0Items[0].checked, false)
    assert.equal(parsed.p0Items[1].checked, true)

    assert.equal(parsed.tracks.length, 2)
    assert.equal(parsed.tracks[0].name, '云枢网关')
    assert.equal(parsed.tracks[0].stage, 'M1 验绿')
    assert.equal(parsed.tracks[0].todos.length, 2)
    assert.equal(parsed.tracks[0].blockers.length, 1)
    assert.equal(parsed.tracks[1].statusText, '🟡 待拍板')
    assert.equal(parsed.archivedCount, 1)
  })

  test('tolerates heading wording and emoji variations without throwing', () => {
    const variant = `
## P0 本周重点
- [ ] 云枢网关: 测试无粗体格式

## 业务主线
### 内容工坊
- **现状**：
  - 素材已就绪
- **待办**：
  - [ ] 定稿封面
`
    const parsed = parseObsidianMasterPlanMarkdown(variant)
    assert.equal(parsed.ok, true)
    assert.equal(parsed.p0Items.length, 1)
    assert.equal(parsed.p0Items[0].tag, '云枢网关')
    assert.equal(parsed.tracks.length, 1)
    assert.equal(parsed.tracks[0].name, '内容工坊')
    assert.equal(parsed.tracks[0].todos.length, 1)
  })

  test('read-only reader caches by mtime, never writes file, and handles missing path gracefully', async () => {
    const reader = new ObsidianReadOnlyReader()
    const missing = await reader.readPlan('/non-existent-path/does-not-exist.md')
    assert.equal(missing.ok, false)
    assert.ok(missing.error && missing.error.includes('不存在'))

    const dir = await mkdtemp(join(tmpdir(), 'mc-obs-test-'))
    const file = join(dir, 'plan.md')
    try {
      await writeFile(file, SAMPLE_MD, 'utf8')
      const before = await stat(file)
      const first = await reader.readPlan(file)
      const second = await reader.readPlan(file)
      const after = await stat(file)

      assert.equal(first.ok, true)
      assert.equal(first, second)
      assert.equal(before.mtimeMs, after.mtimeMs)
      assert.equal(before.size, after.size)
    } finally {
      await rm(file, { force: true })
      await rm(dir, { recursive: true, force: true })
    }
  })
})
