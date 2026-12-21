# 工作与聊天总控面板（`mission-control-panel` · v0.3.1）

Orca 原生右侧边栏插件（`execution: "trusted-worker"` + HTML 面板 `whenHidden: "keep"` + 底部状态栏胶囊）。将跨 Bot 事项、未立项 Bot 短期问答与项目工作树对话收拢到一个清晰的队列工作台，提供免点开端到端流程轨、一键聚焦直达与多泳道全景图。

## 核心功能

- **7 个互斥状态队列（唯一真相源）**
  - 顶栏常驻 `全部 / 需处理 / 新回复 / 中断 / 执行中 / 等待中 / 已回复 / 已结束` 计数条，每项任务只归入一个队列；
  - 统一优先级排序（`需处理 → 新回复 → 中断 → 执行中 → 等待中 → 已回复 → 已结束`），截断前保护高优先级项；
  - `已回复` 默认预览最近 3 项可展开，`已结束` 默认折叠；支持 `按状态` / `按分类` 一键切换分组，分组可折叠并在搜索/筛选时自动展开；
  - 顶部队列条、分组标题、全景图与底部状态栏胶囊全部由同一份 `snapshot.tasks` 互斥派生。
- **动态项目归属 + 可选自定义别名规则**
  - 自动读取 Orca 中真实的 Git 仓库名完成任务与对话归类；
  - 无需修改源码，可在插件设置 `projectAliasRules` 中自定义「显示项目名 = 仓库名或关键词」规则，将多仓库或关键词归入同一项目分类；
  - Bot 短期问答仅依据标题与用户提问判定归属，避免 AI 回复中的免责声明造成误分类。
- **卡片内嵌端到端流程轨 & 并发安全归档**
  - 单卡免点开直显完整 `12px` 流程节点轨（3–4 步问答紧凑内联排布，5 步以上跨 Bot 流程支持悬停/点击阶段直达对应对话）；
  - 自动识别定时等待（`waiting` + 自动化唤醒时间）；仅事项自身处于 `in_progress` 时继承关联对话的 `working / interrupted / unread` 实时态，杜绝共享群聊串染；
  - 问答与项目对话支持一键 `归档` / `恢复`（持久化于 `storage:own`），串行写入并阻止归档执行中/待确认对话，有新消息时自动重激活。
- **精准直达与优雅降级**
  - Bot 事项与短期对话优先通过受限白名单 CLI 执行 `orca bot chats open <chatId> --bot <botName> --focus --json`；失败时回退至 `terminal.focus` → `workspace.open`；
  - 项目工作树对话走 `projectChat.open`，仅通过公开 Host API（`workspace.open` / `terminal.focus`）与公开 CLI（`orca worktree activate` / `orca terminal switch`）跳转；无 PTY 的结构化会话会自动打开对应工作树；
  - 全部 Worker RPC 输出经严格 JSON 净值化，L2 不可用时保持诚实的 `l1` 状态提示。
- **多泳道全景图 & 工作区实时视图**
  - 顶栏 `↗` 打开多泳道任务全景图，保留 `12px` 节点流程轨与互斥队列筛选；
  - `工作区` Tab 聚焦 Bot / 项目群 / 代码 Worktree 实时状态与切窗；搜索抽屉保留中文 IME 组字安全。

## 安装方式

- **方式一：Orca 插件市场（推荐）**
  1. 在 Orca 中打开 **Settings → Plugins**，搜索 **工作与聊天总控**（`tat-l.mission-control-panel`）并点击安装；
  2. 或使用 CLI 安装：
     ```bash
     orca plugin install tat-l.mission-control-panel
     ```
- **方式二：从 GitHub 仓库直接安装**
  ```bash
  orca plugin install TAT-L/orca-mission-control-panel
  ```

> **权限说明**：本插件使用 `trusted-worker` 模式运行，首次安装时 Orca 会展示完整权限列表与仓库来源，确认授权后启用。

## 插件设置

| 设置项 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `projectAliasRules` | `""` | 可选。每行（或分号分隔）一条 `显示项目名 = 仓库名或关键词1, 关键词2`；留空时自动按 Orca 真实 Git 仓库名归类。 |
| `defaultTaskGroupBy` | `"status"` | 默认分组方式：`status`（按状态）或 `project`（按分类/项目）。 |
| `l2Enabled` | `true` | 是否启用 L2 只读聚合（Bot Items / 聊天 / 项目工作树）；关闭后仅展示 L1 原生实时态。 |
| `l2RefreshIntervalSec` | `25` | L2 后台轮询与防抖缓存间隔（10–300 秒）。 |
| `showSourceBadges` | `false` | 是否在行内显示 L1 / L2 数据源溯源标。 |
| `obsidianPlanPath` | `""` | 可选。本地 Obsidian Markdown 待办文件的绝对路径（严格只读，留空自动跳过；当前版本不再将笔记待办混入任务队列）。 |

### `projectAliasRules` 配置示例

```text
电商后台 = shop-api, erp, 订单
移动端 = mobile-app, ios, android
```

## 最小权限清单（6 项）

| 权限 | 用途 |
| :--- | :--- |
| `workspace:read` | 读取项目、工作区、终端及实时状态变更通知 |
| `workspace:write` | 打开工作区、聚焦终端与跳转对应对话 |
| `agent:read` | 订阅 Agent 状态变更事件 |
| `automation:read` | 只读读取自动化任务与下次定时唤醒时间 |
| `storage:own` | 持久化保存对话归档记录（`mc.chatArchive.v1`） |
| `settings:own` | 读取与管理插件自身设置 |

## 运行环境与可选依赖

- **Orca 版本**：`>= 1.4.291`
- **系统说明**：核心队列、Bot 聚合、状态栏胶囊与跳转能力全部基于 Orca 公开 Host API 与公开 `orca` CLI（**零内部私有运行时模块依赖**）；默认 CLI 路径查找优先读取 `ORCA_CLI_COMMAND` / `ORCA_CLI_BIN_DIR` 并回退至常见安装路径与 `PATH`。
- **可选：AI 自动起名**：重命名项目对话时可选调用本机 OpenAI 兼容接口（默认 `http://127.0.0.1:1234`，如 LM Studio）；未启动本地模型服务不影响面板其他任何功能。

## 本地开发与校验

```bash
orca plugin validate . --json
orca plugin inspect . --json
orca plugin test . --json
orca plugin check . --json
```

## 历史版本文档

- [docs/v0.2.11.md](docs/v0.2.11.md) — 执行态归属修复
- [docs/v0.2.10.md](docs/v0.2.10.md) — 配色回归修复
- [docs/v0.2.9.md](docs/v0.2.9.md) — 七类互斥队列与并发归档保护
- [docs/v0.2.8.md](docs/v0.2.8.md) — 卡片内全流程轨直显
- [docs/v0.2.7.md](docs/v0.2.7.md) — 扁平单卡一键直达
- [docs/v0.2.6.md](docs/v0.2.6.md) — 归属分类抬头与回复状态遥测
- [docs/v0.2.5.md](docs/v0.2.5.md) — 纳入项目工作树对话

## 开源协议

[MIT](LICENSE)
