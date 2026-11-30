/**
 * dsh-reavideo —— 宿主半边。
 *
 * 干三件事：
 *   ① `/dsh-reavideo/config.json`  —— 读/写生效配置（界面设置卡片用）
 *   ② `/dsh-reavideo/probe`        —— 探测 rea-video 到底起没起（带超时）
 *   ③ `/dsh-reavideo/upstream/*`   —— 反向代理，把 rea-video 搬到 DSH 同源下
 *
 * 设计取舍（每条都是为了「插件挂了不能连累 DSH 起来」）：
 *   - `inject = []`，且不 import 任何 @deepseek-ai/*（连 schemastery 都不 import）。
 *     产物只用 node: 内建，所以不存在「依赖解析不到 ⇒ 模块求值即抛 ⇒ fiber FAILED」。
 *   - `webServer` 用 `ctx.inject(['webServer'], ...)` 迟到接入：服务没就绪就等，
 *     不阻塞 apply，也不会因为宿主没有 webServer 而让整个插件失败。
 *   - 任何一步出错都只 warn，不向上抛。
 *   - 反向代理的失败路径自己回 502 + 可读 JSON，不把异常甩给 Express。
 */
import os from 'node:os'
import { fileURLToPath } from 'node:url'

import { loadConfig, resolveDshHome, writeConfig, normalizeUpstream, normalizePath } from './lib/config.js'
import { createProxyHandler, PROXY_PREFIX } from './lib/proxy.js'

/** Cordis 诊断用的插件名。 */
export const name = 'dsh-reavideo'

/** 没有必需服务：`webServer` 与 `tools` 都走迟到注入。 */
export const inject = []

/** 与 package.json 的 version 保持一致。 */
export const VERSION = '0.1.0'

/** 配置路由。 */
export const CONFIG_ROUTE = '/dsh-reavideo/config.json'
/** 探测路由。 */
export const PROBE_ROUTE = '/dsh-reavideo/probe'

/** 探测请求体上限（只收一个 URL 字符串）。 */
const BODY_LIMIT = 8192

/**
 * 取一行错误描述。
 * @param {unknown} error 任意抛出的值。
 * @returns {string} 文本。
 */
function describe(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * 探测一个地址是否活着。直接打配置的 upstream 根路径。
 * @param {string} url 目标地址。
 * @param {number} timeoutMs 超时。
 * @returns {Promise<{ ok: boolean, status?: number, ms: number, upstream?: string, detail?: string }>} 结果。
 */
async function probe(url, timeoutMs) {
  const started = Date.now()
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)

  let target = url
  try {
    const parsed = new URL(url)
    if (parsed.pathname === '/' || parsed.pathname === '') {
      parsed.pathname = '/'
      parsed.search = ''
      parsed.hash = ''
      target = parsed.toString()
    }
  } catch {
    /* 不是合法 URL 就原样打 */
  }

  try {
    const response = await fetch(target, {
      method: 'GET',
      redirect: 'manual',
      signal: controller.signal,
      headers: { 'User-Agent': `dsh-reavideo/${VERSION}` },
    })
    // 只关心「有没有应答」，不读正文，避免把整张首页拉下来。
    try {
      await response.body?.cancel()
    } catch {
      /* 已经关掉了 */
    }
    return { ok: true, status: response.status, ms: Date.now() - started, upstream: target }
  } catch (error) {
    return { ok: false, ms: Date.now() - started, upstream: target, detail: describe(error) }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 读一个小 JSON 请求体。
 * @param {import('node:http').IncomingMessage} req 请求。
 * @returns {Promise<Record<string, unknown>>} 解析结果（可能为空对象）。
 */
function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    /** @type {Buffer[]} */
    const chunks = []
    let size = 0
    let done = false
    req.on('data', (chunk) => {
      if (done) return
      size += chunk.length
      if (size > BODY_LIMIT) {
        done = true
        reject(new Error('body too large'))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on('error', (error) => {
      if (done) return
      done = true
      reject(error)
    })
    req.on('end', () => {
      if (done) return
      done = true
      const text = Buffer.concat(chunks).toString('utf8').trim()
      if (text === '') {
        resolve({})
        return
      }
      try {
        const parsed = JSON.parse(text)
        resolve(typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? parsed : {})
      } catch (error) {
        reject(new Error(`invalid JSON: ${describe(error)}`))
      }
    })
  })
}

/**
 * 插件主体。
 * @param {import('@deepseek-ai/cordis').Context} ctx 插件上下文。
 */
export function apply(ctx) {
  const packageRoot = fileURLToPath(new URL('.', import.meta.url))
  const homeDir = resolveDshHome(process.env, os.homedir)

  /** 每次都重读配置：改完刷新页面即生效，不用重启。 */
  const current = () => loadConfig({ packageRoot, homeDir })

  const warn = (message) => {
    try {
      ctx.logger?.warn?.(`[${name}] ${message}`)
    } catch {
      /* 日志不该成为失败原因 */
    }
  }
  const info = (message) => {
    try {
      ctx.logger?.info?.(`[${name}] ${message}`)
    } catch {
      /* 同上 */
    }
  }

  /**
   * 回一个 JSON。
   * @param {import('node:http').ServerResponse} res 响应。
   * @param {number} status 状态码。
   * @param {unknown} body 内容。
   */
  const json = (res, status, body) => {
    const text = JSON.stringify(body)
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': Buffer.byteLength(text),
      'Cache-Control': 'no-store',
    })
    res.end(text)
  }

  /** 给客户端用的配置快照（不含任何隐私字段，本来也没有）。 */
  const snapshot = () => {
    const { config, sources, warnings, writeTarget } = current()
    for (const warning of warnings) warn(warning)
    return {
      version: VERSION,
      ...config,
      prefix: PROXY_PREFIX,
      sources,
      warnings,
      configFile: writeTarget ?? null,
    }
  }

  // ── 路由：webServer 是可选能力，晚到就晚接，不阻塞 apply ──
  ctx.inject(['webServer'], (child) => {
    child.effect(() => {
      /** @type {Array<() => void>} */
      const disposers = []

      // ① 配置：GET 读快照，POST 写补丁，DELETE 恢复默认。
      disposers.push(
        child.webServer.register({
          kind: 'exact',
          path: CONFIG_ROUTE,
          handler: async (req, res) => {
            const method = String(req.method ?? 'GET').toUpperCase()

            if (method === 'GET') {
              try {
                json(res, 200, { ok: true, ...snapshot() })
              } catch (error) {
                json(res, 500, { ok: false, error: describe(error) })
              }
              return
            }

            if (method !== 'POST' && method !== 'DELETE') {
              json(res, 405, { ok: false, error: 'use GET, POST or DELETE' })
              return
            }

            if (method === 'DELETE') {
              // 删掉用户配置文件最干净：之后读到的就是内置默认值。
              const target = snapshot().configFile
              try {
                if (target !== null) {
                  const { unlinkSync } = await import('node:fs')
                  try {
                    unlinkSync(target)
                  } catch (error) {
                    if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ENOENT') throw error
                  }
                }
                json(res, 200, { ok: true, ...snapshot() })
              } catch (error) {
                json(res, 500, { ok: false, error: describe(error) })
              }
              return
            }

            try {
              const body = await readJsonBody(req)
              /** @type {Record<string, unknown>} */
              const next = {}
              if (body.upstream !== undefined) {
                const upstream = normalizeUpstream(body.upstream)
                if (upstream === undefined) {
                  json(res, 400, { ok: false, error: 'upstream 必须是 http(s) 地址' })
                  return
                }
                next.upstream = upstream
              }
              if (body.label !== undefined) next.label = String(body.label).slice(0, 60)
              if (body.initialPath !== undefined) next.initialPath = normalizePath(body.initialPath)
              if (body.proxy !== undefined) next.proxy = body.proxy === true

              if (Object.keys(next).length === 0) {
                json(res, 400, { ok: false, error: '没有可写的字段（upstream / label / initialPath / proxy）' })
                return
              }

              const { file } = writeConfig({ homeDir, patch: next })
              info(`配置已更新：${file}`)
              json(res, 200, { ok: true, wrote: file, ...snapshot() })
            } catch (error) {
              json(res, 400, { ok: false, error: describe(error) })
            }
          },
        }),
      )

      // ② 探测：GET /dsh-reavideo/probe[?url=...]
      disposers.push(
        child.webServer.register({
          kind: 'exact',
          path: PROBE_ROUTE,
          handler: async (req, res) => {
            const url = new URL(String(req.url ?? '/'), 'http://127.0.0.1')
            const { config } = current()
            const target = normalizeUpstream(url.searchParams.get('url')) ?? String(config.upstream)
            const result = await probe(target, Number(config.probeTimeoutMs) || 2500)
            json(res, 200, { ok: true, probe: result, prefix: PROXY_PREFIX })
          },
        }),
      )

      // ③ 反向代理：同源 iframe 的唯一可靠办法（侧栏永远不走它）。
      disposers.push(
        child.webServer.register({
          kind: 'prefix',
          path: PROXY_PREFIX,
          handler: createProxyHandler({
            getUpstream: () => String(current().config.upstream),
            getTimeout: () => Number(current().config.proxyTimeoutMs) || 900000,
            onWarn: warn,
          }),
        }),
      )

      return () => {
        for (const dispose of disposers) {
          try {
            dispose()
          } catch {
            /* 已经注销 */
          }
        }
      }
    })
  })

  // ── 给 Agent 一个可用的小工具：查状态，不用它也能用 ──
  ctx.inject(['tools'], (child) => {
    try {
      const disposer = child.tools.register({
        name: 'reavideo_status',
        description:
          'Check whether the configured rea-video docs/upstream URL is reachable, and report the DSH sidebar embed address. Read-only; does not run the CLI.',
        parameters: {
          type: 'object',
          properties: {
            url: { type: 'string', description: 'Override the upstream URL to probe (default: configured upstream)' },
          },
          required: [],
        },
        output: {
          schema: { type: 'string' },
          render: (_args, value) => [{ type: 'text', text: String(value) }],
        },
        async execute(args) {
          const { config } = current()
          const target = normalizeUpstream(args?.url) ?? String(config.upstream)
          const result = await probe(target, Number(config.probeTimeoutMs) || 2500)
          const lines = [
            result.ok ? `rea-video 可达：${target}` : `rea-video 不可达：${target}`,
            result.ok ? `HTTP ${result.status} · ${result.ms}ms` : `原因：${result.detail ?? 'unknown'} (${result.ms}ms)`,
            `侧栏嵌入：${String(config.upstream).replace(/\/+$/, '')}${config.initialPath}（代理 ${config.proxy ? '开' : '关'}，侧栏始终直连上游）`,
          ]
          if (!result.ok) {
            lines.push(
              '提示：rea-video 没有本机 Web 面板。侧栏默认打开 GitHub 仓库页；本机 CLI 见仓库根 `./start-rea-video.sh`。',
            )
          }
          return lines.join('\n')
        },
      })
      if (typeof disposer === 'function') child.effect(() => disposer)
    } catch (error) {
      warn(`注册 reavideo_status 工具失败（不影响侧栏）：${describe(error)}`)
    }
  })

  try {
    const { config, sources, warnings } = current()
    for (const warning of warnings) warn(warning)
    info(
      `已就绪：${config.label} → ${config.upstream}（代理 ${config.proxy ? '开' : '关'}，配置来源：${
        sources.length === 0 ? '默认值' : sources.join(' → ')
      }）`,
    )
  } catch (error) {
    warn(`配置读取失败，将使用默认值：${describe(error)}`)
  }
}
