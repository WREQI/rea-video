/**
 * 反向代理 —— 把 rea-video 搬进 DSH 的同源路径下。
 *
 * 为什么需要它：iframe 直连 `https://github.com/JuneYaooo/rea-video` 在普通浏览器里就能用
 * （rea-video 若允许被嵌即可直连；不带 X-Frame-Options /
 * CSP frame-ancestors；页面自己就是上游 origin，直连正好对得上），
 * 但桌面壳用自定义协议加载页面时，跨源 iframe 可能被当成不安全来源。
 * 走同源前缀就没有这个问题。
 *
 * 难点是 rea-video 前端用的是**绝对路径** `/api/...`：挂在 `/dsh-reavideo/upstream/`
 * 下面时，页面自己的请求会打到 DSH 根，撞上 DSH 的 API。`<base>` 只影响相对 URL，
 * 救不了绝对路径，所以这里在 HTML 里注入一段改写器，接管 fetch / XHR / EventSource
 * 的 URL 解析。这是代理模式下唯一可靠的通用办法。
 *
 * 注意：DSH 自带的 browser 页签会拒绝同源地址（application-origin），
 * 所以侧栏永远直连上游，这份代理只作为备用能力挂着。
 */
import http from 'node:http'
import https from 'node:https'
import zlib from 'node:zlib'

/** 代理挂载前缀（DSH 侧的路径）。 */
export const PROXY_PREFIX = '/dsh-reavideo/upstream'

/** 转发时要丢掉的逐跳头。 */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
])

/** 响应里不能原样透传的头（长度和编码会因为我们改写而失效）。 */
const REWRITE_STRIP = new Set(['content-length', 'content-encoding', 'content-security-policy', 'content-security-policy-report-only', 'x-frame-options'])

/**
 * 注入到 HTML 里的改写器。
 *
 * 只做一件事：把「以 `/` 开头、但不是我们自己前缀」的 URL 加上前缀。
 * 覆盖 fetch、XMLHttpRequest、EventSource 三条路径。
 *
 * @param {string} prefix 前缀（末尾不带斜杠）。
 * @returns {string} 要注入的 `<script>` 标签。
 */
function rewriteScript(prefix) {
  const json = JSON.stringify(prefix)
  return `<script data-dsh-reavideo>
(function(){
  var P = ${json};
  function fix(u){
    try {
      if (typeof u !== 'string') return u;
      if (u.indexOf(P + '/') === 0 || u === P) return u;
      if (u.charAt(0) !== '/') return u;
      if (u.indexOf('//') === 0) return u;
      return P + u;
    } catch (e) { return u; }
  }
  var of = window.fetch;
  if (typeof of === 'function') {
    window.fetch = function(input, init){
      if (typeof input === 'string') input = fix(input);
      else if (input && typeof input.url === 'string' && input.url.charAt(0) === '/') {
        try { input = new Request(fix(input.url), input); } catch (e) {}
      }
      return of.call(this, input, init);
    };
  }
  var oo = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function(method, url){
    var args = Array.prototype.slice.call(arguments);
    args[1] = fix(url);
    return oo.apply(this, args);
  };
  if (typeof EventSource === 'function') {
    var OE = window.EventSource;
    var NE = function(url, cfg){ return new OE(fix(url), cfg); };
    NE.prototype = OE.prototype;
    window.EventSource = NE;
  }
})();
</script>`
}

/**
 * 解压响应体（如果被压缩过）。
 * @param {Buffer} body 原始字节。
 * @param {string} encoding content-encoding 值。
 * @returns {Buffer} 解压后的字节。
 */
function decompress(body, encoding) {
  const kind = String(encoding || '').toLowerCase().trim()
  if (kind === '' || kind === 'identity') return body
  try {
    if (kind === 'gzip' || kind === 'x-gzip') return zlib.gunzipSync(body)
    if (kind === 'deflate') return zlib.inflateSync(body)
    if (kind === 'br') return zlib.brotliDecompressSync(body)
  } catch {
    /* 解不开就原样发回去，总比 500 好 */
  }
  return body
}

/**
 * 判断这个响应是不是会被注入改写的 HTML。
 * @param {Record<string, string | string[] | undefined>} headers 响应头。
 * @returns {boolean} 判定结果。
 */
function isHtml(headers) {
  const raw = headers['content-type']
  const value = Array.isArray(raw) ? raw[0] : raw
  return typeof value === 'string' && value.toLowerCase().includes('text/html')
}

/**
 * 把响应头整理成可转发的形状。
 * @param {import('node:http').IncomingHttpHeaders} headers 上游响应头。
 * @param {boolean} rewriting 是否要改写正文。
 * @returns {Record<string, string | string[]>} 整理后的头。
 */
function forwardHeaders(headers, rewriting) {
  /** @type {Record<string, string | string[]>} */
  const out = {}
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue
    const lower = key.toLowerCase()
    if (HOP_BY_HOP.has(lower)) continue
    if (rewriting && REWRITE_STRIP.has(lower)) continue
    out[key] = value
  }
  return out
}

/**
 * 造一个代理处理器。
 * @param {{ getUpstream: () => string, getTimeout: () => number, onWarn?: (message: string) => void }} options 上游解析与超时。
 * @returns {(req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => void} 处理器。
 */
export function createProxyHandler({ getUpstream, getTimeout, onWarn }) {
  const warn = typeof onWarn === 'function' ? onWarn : () => {}

  return function handle(req, res) {
    let upstream
    try {
      upstream = new URL(getUpstream())
    } catch (error) {
      res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' })
      res.end(JSON.stringify({ error: `upstream 配置无效：${String(error?.message ?? error)}` }))
      return
    }

    // 去掉挂载前缀，剩下的就是 rea-video 自己的路径。
    const rawUrl = String(req.url ?? '/')
    const queryIndex = rawUrl.indexOf('?')
    const pathPart = queryIndex === -1 ? rawUrl : rawUrl.slice(0, queryIndex)
    const search = queryIndex === -1 ? '' : rawUrl.slice(queryIndex)
    let rest = pathPart.startsWith(PROXY_PREFIX) ? pathPart.slice(PROXY_PREFIX.length) : pathPart
    if (rest === '') rest = '/'
    if (!rest.startsWith('/')) rest = `/${rest}`

    const basePath = upstream.pathname.replace(/\/+$/, '')
    const target = new URL(upstream.origin)
    target.pathname = `${basePath}${rest}` || '/'
    target.search = search

    /** @type {Record<string, string | string[]>} */
    const headers = {}
    for (const [key, value] of Object.entries(req.headers)) {
      if (value === undefined) continue
      const lower = key.toLowerCase()
      if (HOP_BY_HOP.has(lower)) continue
      if (lower === 'host') continue
      headers[key] = value
    }
    // 让上游看到自己的 host，而不是 DSH 的；有些框架会据此拼绝对链接。
    headers.host = target.host

    // 浏览器发来的是 DSH 的 origin/referer。上游 CORS 可能只放行 localhost /
    // 127.0.0.1，白名单会拦 DSH origin；所以把两者的主机部分换成上游的。
    for (const key of ['origin', 'referer']) {
      const raw = headers[key]
      const value = Array.isArray(raw) ? raw[0] : raw
      if (typeof value !== 'string' || value === '') continue
      try {
        const parsed = new URL(value)
        parsed.protocol = target.protocol
        parsed.host = target.host
        headers[key] = parsed.toString()
      } catch {
        /* 不是合法 URL 就原样留着，让上游自己判断 */
      }
    }

    delete headers['accept-encoding']

    const transport = target.protocol === 'https:' ? https : http
    const request = transport.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port,
        method: req.method,
        path: `${target.pathname}${target.search}`,
        headers,
      },
      (upstreamRes) => {
        const status = upstreamRes.statusCode ?? 502
        const rewriting = isHtml(upstreamRes.headers)
        const location = upstreamRes.headers.location

        /** @type {Buffer[]} */
        const chunks = []
        upstreamRes.on('data', (chunk) => chunks.push(chunk))
        upstreamRes.on('error', (error) => {
          warn(`上游响应中断：${String(error?.message ?? error)}`)
          if (!res.headersSent) {
            res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' })
            res.end('upstream response failed')
          } else {
            res.destroy()
          }
        })
        upstreamRes.on('end', () => {
          if (res.writableEnded) return
          let body = Buffer.concat(chunks)

          if (rewriting) {
            body = decompress(body, String(upstreamRes.headers['content-encoding'] ?? ''))
            const html = body.toString('utf8')
            const tag = rewriteScript(PROXY_PREFIX)
            const injected = /<head[^>]*>/i.test(html)
              ? html.replace(/<head[^>]*>/i, (match) => `${match}${tag}`)
              : `${tag}${html}`
            body = Buffer.from(injected, 'utf8')
          }

          const outHeaders = forwardHeaders(upstreamRes.headers, rewriting)
          if (typeof location === 'string' && location.startsWith('/') && !location.startsWith(PROXY_PREFIX)) {
            outHeaders.location = `${PROXY_PREFIX}${location}`
          }
          outHeaders['content-length'] = String(body.length)

          res.writeHead(status, outHeaders)
          if (req.method === 'HEAD') {
            res.end()
            return
          }
          res.end(body)
        })
      },
    )

    request.setTimeout(getTimeout(), () => {
      request.destroy(new Error(`上游 ${target.origin} 超时`))
    })

    request.on('error', (error) => {
      warn(`代理失败 ${target.origin}${target.pathname}：${String(error?.message ?? error)}`)
      if (res.headersSent) {
        res.destroy()
        return
      }
      const payload = JSON.stringify({
        error: 'reavideo upstream unreachable',
        upstream: target.origin,
        detail: String(error?.message ?? error),
      })
      res.writeHead(502, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(payload),
        'Cache-Control': 'no-store',
      })
      res.end(payload)
    })

    req.pipe(request)
  }
}
