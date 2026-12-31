# 仓库协作硬规约（AGENTS.md）

本仓库为 Orca 插件 `mission-control-panel`（工作与聊天总控）。任何在本仓库工作的 Agent（Antigravity、Codex、Claude Code 等）均须遵守以下规范：

## 1. 双分支隔离规范

- **`main`（公开市场版）**：上架插件商店的纯公开 API 分支。
  - **严禁**带入任何私有会话直跳通道实现、脚本或内部运行时调用引用。
  - **严禁**未经主人明确要求创建新 Git Tag 或修改版本号（`package.json` / `orca-plugin.json`）。
- **`local/with-session-reveal`（本机完整版）**：本机日常使用的完整分支，通过合并 `main` 同步公共改动，同时保留本机直跳通道。
  - 日常收工后，工作区须保持检出 `local/with-session-reveal`，且 `git status` 干净、无遗留未提交改动。
- **双分支改动流向**：所有公共 UI / CSS / 文档 / 规则改动一律先在 `main` 校验并提交，再合并至 `local/with-session-reveal`；不得反向将本机私有改动合入 `main`。

## 2. 本机热装生效后必做双分支备份收口

本仓库当前无独立本地热装脚本。任何 Agent 将改动热装同步至本机运行插件并经确认生效后（或结束热装回合前），**必须执行 `git status` 检查**：

1. **已完成、准备收口**：
   - 运行全量单测与插件校验（见第 3 节），并在 `main` 确认零私有会话直跳引用。
   - 先提交并推送 `origin/main`（非强推）。
   - 再切回 `local/with-session-reveal`，合并最新 `main`，核验改动与单测全绿后推送 `origin/local/with-session-reveal`（非强推）。
   - 确认当前分支为 `local/with-session-reveal`、`git status --porcelain` 为空、两分支与远端偏差均为 `0 0`。
2. **主人表示还要继续调样式、暂不提交**：
   - 必须在回复末尾显式提醒：`当前有 N 个已热装文件尚未提交远端备份`，杜绝热装后遗忘在本地裸奔。

## 3. 校验命令与安全红线

- **单测**：`npm test`（即 `orca plugin test .`）
- **插件合规校验**：`"${ORCA_CLI_COMMAND:-orca}" plugin validate .` 与 `"${ORCA_CLI_COMMAND:-orca}" plugin check .`
- **零打扰原则**：仅做仓库代码检查、测试与 Git 备份时，**严禁**触碰、重装、重载或重启本机正在运行的 `local.mission-control-panel` 插件实例。
- **禁止危险操作**：严禁使用 `rm -rf`、强推（`git push --force`）或擅自打新 Git Tag。
