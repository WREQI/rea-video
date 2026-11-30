/**
 * 配置解析 —— 一个文件，读一次不缓存，改完刷新页面即生效。
 *
 * 顺序（后者覆盖前者）：
 *   1. 内置默认值
 *   2. 包内 `reavideo.config.json`（可选，仓库里给人看的一份样例）
 *   3. `$DSH_HOME/dsh-reavideo.json`（界面设置卡片写的就是它）
 *
 * 之所以不用 profile 的 cordis.patch.yml：那份文件是 loader 的组合层，
 * 手改容易把 profile 弄坏；而且桌面壳启动期读它一次，改完不重启不生效。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** 默认值。rea-video 是 CLI，侧栏默认打开上游 GitHub 仓库页。 */
export const DEFAULTS = Object.freeze({
  /** rea-video 文档或仓库页地址。 */
  upstream: 'https://github.com/JuneYaooo/rea-video',
  /** 侧栏里显示的名字。 */
  label: 'rea-video',
  /** 打开侧栏时自动点开的路径（相对 upstream 根）。 */
  initialPath: '/',
  /**
   * 走本地反向代理。
   *
   * 默认**关闭**：宿主自带 browser 页签会拒绝打开与 DSH 同源的地址
   * （parseBrowserAddress 的 application-origin），而代理地址正是同源。
   * 侧栏永远直连 `https://github.com/JuneYaooo/rea-video/`（页面自己就是这个 origin，CORS
   * 白名单只放行 localhost/127.0.0.1，正好对得上）。只有将来遇到不允许
   * 被嵌的版本时，才需要换成别的宿主方式。
   */
  proxy: false,
  /** 代理超时（毫秒）。对话 SSE / 长任务时页面会挂着，给宽一点。 */
  proxyTimeoutMs: 15 * 60 * 1000,
  /** 探测上游是否活着时的超时（毫秒）。 */
  probeTimeoutMs: 2500,
})

/** 配置文件名（`$DSH_HOME` 下）。 */
export const CONFIG_FILE = 'dsh-reavideo.json'

/**
 * 取 DSH home。
 * @param {NodeJS.ProcessEnv} env 环境变量。
 * @param {() => string} homedir 主目录解析器。
 * @returns {string | undefined} 绝对路径；都拿不到就是 undefined。
 */
export function resolveDshHome(env = process.env, homedir = os.homedir) {
  const fromEnv = typeof env.DSH_HOME === 'string' && env.DSH_HOME !== '' ? env.DSH_HOME : undefined
  if (fromEnv !== undefined) return path.resolve(fromEnv)
  try {
    return path.join(homedir(), '.dsh')
  } catch {
    return undefined
  }
}

/**
 * 是不是普通对象（不是数组、不是 null）。
 * @param {unknown} value 任意值。
 * @returns {boolean} 判定结果。
 */
export function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 读 JSON 文件，坏了/没有都返回 undefined。
 * @param {string} file 绝对路径。
 * @returns {Record<string, unknown> | undefined} 解析结果。
 */
function readJson(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    return isPlainObject(parsed) ? parsed : undefined
  } catch {
    return undefined
  }
}

/**
 * 把一个 URL 规整成「无尾斜杠的 origin+base」。
 * @param {unknown} value 候选值。
 * @returns {string | undefined} 规整后的地址；不是 http(s) 就 undefined。
 */
export function normalizeUpstream(value) {
  if (typeof value !== 'string' || value.trim() === '') return undefined
  let parsed
  try {
    parsed = new URL(value.trim())
  } catch {
    return undefined
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined
  const pathname = parsed.pathname.replace(/\/+$/, '')
  return `${parsed.origin}${pathname}`
}

/**
 * 把用户填的路径规整成以 `/` 开头的相对路径。
 * @param {unknown} value 候选值。
 * @returns {string} 规整后的路径（至少 `/`）。
 */
export function normalizePath(value) {
  if (typeof value !== 'string' || value.trim() === '') return '/'
  let next = value.trim()
  if (!next.startsWith('/')) next = `/${next}`
  return next
}

/**
 * 取一个有限数字并夹到区间里。
 * @param {unknown} value 候选值。
 * @param {number} fallback 缺省值。
 * @param {number} min 下限。
 * @param {number} max 上限。
 * @returns {number} 结果。
 */
function clampNumber(value, fallback, min, max) {
  const num = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(num)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(num)))
}

/**
 * 合并一层配置。
 * @param {Record<string, unknown>} base 已经算好的配置。
 * @param {Record<string, unknown>} layer 这一层的原始值。
 * @returns {Record<string, unknown>} 新配置。
 */
function merge(base, layer) {
  const next = { ...base }
  const upstream = normalizeUpstream(layer.upstream)
  if (upstream !== undefined) next.upstream = upstream
  if (typeof layer.label === 'string' && layer.label.trim() !== '') next.label = layer.label.trim().slice(0, 60)
  if (typeof layer.initialPath === 'string') next.initialPath = normalizePath(layer.initialPath)
  if (typeof layer.proxy === 'boolean') next.proxy = layer.proxy
  next.proxyTimeoutMs = clampNumber(layer.proxyTimeoutMs, next.proxyTimeoutMs, 5000, 60 * 60 * 1000)
  next.probeTimeoutMs = clampNumber(layer.probeTimeoutMs, next.probeTimeoutMs, 200, 60 * 1000)
  return next
}

/**
 * 解析当前生效配置。
 * @param {{ packageRoot: string, homeDir?: string }} options 包根与 home。
 * @returns {{ config: Record<string, unknown>, sources: string[], warnings: string[], writeTarget?: string }} 结果。
 */
export function loadConfig({ packageRoot, homeDir }) {
  /** @type {string[]} */
  const warnings = []
  /** @type {string[]} */
  const sources = []
  let config = { ...DEFAULTS }

  const packaged = path.join(packageRoot, 'reavideo.config.json')
  const packagedValue = readJson(packaged)
  if (packagedValue !== undefined) {
    config = merge(config, packagedValue)
    sources.push(packaged)
  }

  const writeTarget = homeDir === undefined ? undefined : path.join(homeDir, CONFIG_FILE)
  if (writeTarget !== undefined) {
    const userValue = readJson(writeTarget)
    if (userValue !== undefined) {
      config = merge(config, userValue)
      sources.push(writeTarget)
    }
  }

  if (normalizeUpstream(config.upstream) === undefined) {
    warnings.push('upstream 不是合法的 http(s) 地址，已回退到默认值。')
    config.upstream = DEFAULTS.upstream
  }

  return { config, sources, warnings, writeTarget }
}

/**
 * 把补丁写进用户配置文件（深合并一层，保留其它键）。
 * @param {{ homeDir?: string, patch: Record<string, unknown> }} options 目标与补丁。
 * @returns {{ file: string }} 写到的文件。
 */
export function writeConfig({ homeDir, patch }) {
  if (homeDir === undefined) throw new Error('拿不到 DSH_HOME，无法写配置')
  const file = path.join(homeDir, CONFIG_FILE)
  const existing = readJson(file) ?? {}
  const merged = { ...existing, ...patch }
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify(merged, null, 2)}\n`, 'utf8')
  return { file }
}
