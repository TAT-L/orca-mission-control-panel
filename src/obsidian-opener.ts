import { execFile } from 'node:child_process'
import { access, realpath, stat } from 'node:fs/promises'
import { constants as fsConstants } from 'node:fs'
import { extname, resolve } from 'node:path'
import { promisify } from 'node:util'
import type { ObsidianOpenResult } from './protocol'

const execFileAsync = promisify(execFile)

export type ObsidianOpenerDeps = {
  platform?: NodeJS.Platform
  openBinPath?: string
  obsidianAppPath?: string
  execOpen?: (bin: string, args: readonly string[], timeoutMs: number) => Promise<void>
}

export function buildObsidianOpenUri(absolutePath: string): string {
  return `obsidian://open?path=${encodeURIComponent(absolutePath)}`
}

export async function openConfiguredObsidianPlan(
  configuredPlanPath: string,
  requestedPath?: string,
  deps: ObsidianOpenerDeps = {}
): Promise<ObsidianOpenResult> {
  const trimmedConfigured = (configuredPlanPath || '').trim()
  if (!trimmedConfigured) {
    return {
      ok: false,
      method: 'fallback',
      error: '未配置 Obsidian 总控计划路径'
    }
  }

  let canonicalConfigured: string
  try {
    const absConfigured = resolve(trimmedConfigured)
    canonicalConfigured = await realpath(absConfigured)
    const st = await stat(canonicalConfigured)
    if (!st.isFile() || extname(canonicalConfigured).toLowerCase() !== '.md') {
      return {
        ok: false,
        method: 'fallback',
        resolvedPath: canonicalConfigured,
        error: '配置路径必须是已存在的 Markdown（.md）文件'
      }
    }
  } catch {
    return {
      ok: false,
      method: 'fallback',
      resolvedPath: resolve(trimmedConfigured),
      error: 'Obsidian 总控计划文件不存在或无权读取'
    }
  }

  // Strict single-file allowlist: if caller passes a path, it MUST resolve to the exact configured plan file
  if (typeof requestedPath === 'string' && requestedPath.trim().length > 0) {
    try {
      const canonicalRequested = await realpath(resolve(requestedPath.trim()))
      if (canonicalRequested !== canonicalConfigured) {
        return {
          ok: false,
          method: 'fallback',
          resolvedPath: canonicalConfigured,
          error: '仅允许打开插件设置中配置的总控计划文件（白名单拦截）'
        }
      }
    } catch {
      return {
        ok: false,
        method: 'fallback',
        resolvedPath: canonicalConfigured,
        error: '请求路径无效或不在允许白名单内'
      }
    }
  }

  const obsidianUri = buildObsidianOpenUri(canonicalConfigured)
  const platform = deps.platform ?? process.platform
  const openBinPath = deps.openBinPath ?? '/usr/bin/open'
  const obsidianAppPath = deps.obsidianAppPath ?? '/Applications/Obsidian.app'

  if (platform !== 'darwin') {
    return {
      ok: false,
      method: 'fallback',
      resolvedPath: canonicalConfigured,
      obsidianUri,
      error: '当前系统不支持通过 macOS open 唤起 obsidian:// 协议，已回退路径提示'
    }
  }

  if (!deps.execOpen) {
    try {
      await access(openBinPath, fsConstants.X_OK)
      await stat(obsidianAppPath)
    } catch {
      return {
        ok: false,
        method: 'fallback',
        resolvedPath: canonicalConfigured,
        obsidianUri,
        error: '未检测到本机 Obsidian 应用或 /usr/bin/open，已回退路径提示'
      }
    }
  }

  try {
    const runner =
      deps.execOpen ??
      (async (bin, args, timeoutMs) => {
        await execFileAsync(bin, [...args], { timeout: timeoutMs })
      })
    await runner(openBinPath, [obsidianUri], 5000)
    return {
      ok: true,
      method: 'obsidian-uri',
      resolvedPath: canonicalConfigured,
      obsidianUri
    }
  } catch (err) {
    return {
      ok: false,
      method: 'fallback',
      resolvedPath: canonicalConfigured,
      obsidianUri,
      error: `唤起 Obsidian 失败（${err instanceof Error ? err.message : String(err)}），已回退路径提示`
    }
  }
}
