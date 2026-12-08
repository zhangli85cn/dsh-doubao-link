/**
 * PATH 兜底：桥与宿主读模型目录共用。
 *
 * 为什么单独抽出来
 * ----------------
 * 宿主启动插件时会清洗环境（`env -i` 那种），`doubao` 是 npm 全局安装的包装脚本，
 * 内部要用 node 拉起真正的二进制。PATH 缺这些安装目录时，spawn / execFile 会表现为
 * 「找不到命令」：桥直接握不上手，宿主那边则一律回落到静态模型清单。
 *
 * 桥与宿主对这个问题的判据完全一致，所以只留一份实现，避免两边漂移。
 *
 * @module dsh-doubao-acp/shared/bin-dirs
 */

import { delimiter } from 'node:path'
import process from 'node:process'

/**
 * 常见 node / npm 全局 bin 目录。
 *
 * 全部来自本进程真实环境推得，不硬编码某个用户名；目录不存在时 spawn / execFile
 * 会直接忽略它们。
 *
 * @returns {string[]}
 */
export function commonBinDirs() {
  const dirs = []
  const exe = process.execPath ?? ''
  if (exe !== '') {
    // 当前 node 自己的 bin 目录一定可用。
    const idx = Math.max(exe.lastIndexOf('/'), exe.lastIndexOf('\\'))
    if (idx > 0) dirs.push(exe.slice(0, idx))
  }
  // npm 全局 bin：npm 会把它放在 prefix 下，或 prefix/bin。
  const npmPrefix = process.env.NPM_GLOBAL_BIN ?? process.env.npm_config_prefix ?? process.env.PREFIX
  if (typeof npmPrefix === 'string' && npmPrefix !== '') {
    dirs.push(npmPrefix, `${npmPrefix}/bin`)
  }
  // 用户/系统级常见安装位置，作为最后的兜底。
  if (typeof process.env.HOME === 'string' && process.env.HOME !== '') {
    dirs.push(`${process.env.HOME}/.npm-global/bin`, `${process.env.HOME}/.local/bin`, `${process.env.HOME}/.bun/bin`)
  }
  dirs.push('/usr/local/bin', '/usr/bin', '/bin')
  return [...new Set(dirs)]
}

/**
 * 返回一个带 `extraPathDirs` 的新 env（不改原对象）。
 *
 * 追加到 PATH 末尾而不是开头：用户环境里已有的路径优先，兜底目录只负责「别找不到」。
 * 分隔符必须用 `path.delimiter` —— 硬编码 `':'` 在 Windows 上是错的。
 *
 * @param {Record<string, string | undefined>} env 原环境（如 process.env）
 * @param {string[]} [dirs] 要补进 PATH 的目录
 * @returns {Record<string, string | undefined>} 新 env
 */
export function withExtraPath(env, dirs) {
  const extra = Array.isArray(dirs) ? dirs.filter(d => typeof d === 'string' && d !== '') : []
  const next = { ...(env ?? {}) }
  if (extra.length === 0) return next

  const current = typeof next.PATH === 'string' ? next.PATH : ''
  const parts = current.split(delimiter).filter(Boolean)
  for (const dir of extra) if (!parts.includes(dir)) parts.push(dir)
  next.PATH = parts.join(delimiter)
  return next
}
