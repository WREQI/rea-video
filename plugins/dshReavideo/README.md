# dshReavideo

把 [rea-video](https://github.com/JuneYaooo/rea-video)（视频拆片 / 制作方法取证 CLI）搬进 DSH 的**右侧 Sidebar**，当成一个普通标签页用——不用来回切窗口。

这也是官方 fork（[WREQI/rea-video](https://github.com/WREQI/rea-video)）的插件目录：插件跟上游源码放在同一个仓库里，但**完全不改上游代码**，只在 `plugins/` 下多一个独立包。上游更新时可以整棵 `git pull`，插件不受影响。

上游本身是 **Apache-2.0**；本插件目录单独按 **MIT** 许可。

---

## 它到底做了什么

DSH 是个插件化的 Agent Harness，rea-video 是独立项目。把上游改写成 DSH 插件既没必要也不现实，所以这里用 DSH 的**右侧栏 tab 类型**扩展点，把它作为一页嵌进来。

三块：

| 部分 | 作用 |
| --- | --- |
| **tab 类型** | 向 `ctx.sidebarRightTabs` 注册 `kind: reavideo`，并在「更多工具」放一行，点一下就打开 |
| **同源反向代理** | `/dsh-reavideo/upstream/*` → 把上游搬到 DSH 同源下，绕过 `X-Frame-Options` / CSP（备用，侧栏不用） |
| **设置卡片** | 改地址、开关代理、重新探测、恢复默认，写 `$DSH_HOME/dsh-reavideo.json` |

rea-video 是 Python CLI（`rea-video`），产出 VIDEO.md 拆片，没有 localhost 工作台。侧栏默认打开 GitHub 仓库页；设置里可改成任意 http(s) 文档地址。

### 为什么需要反向代理

`iframe` 直连上游在普通浏览器里通常就能用，但桌面壳用自定义协议加载页面，跨源 iframe 有可能被当成不安全来源拦掉。走同源前缀就没有这个问题。

> 代理默认**关闭**。DSH 自带的 `browser` 页签会拒绝同源地址（`application-origin`），把代理 URL 交给它就会报 `ok: false`。侧栏永远直连配置的 upstream。只有将来遇到不允许被嵌的版本时才需要另想办法。

---

## 安装

rea-video 是 CLI，没有本机 Web 面板。侧栏默认打开上游仓库页。本机命令：`./start-rea-video.sh` 或 `rea-video --help`。

不要在带 `HTTPS_PROXY` / `NO_PROXY`（尤其含 `[::1]`）或 `ANTHROPIC_AUTH_TOKEN` 的 shell 里直接起本机服务：前者让 httpx 解析代理失败，后者可能被上游当成不该出现的密钥。

把插件装进 DSH 的 profile：

```sh
# 桌面 profile 的 `dsh plugin add` 会被 Electron 拦截。
# 开发时改 ~/.dsh/profiles/desktop/package.json：
#   dependencies["dsh-reavideo"] = "link:/path/to/rea-video/plugins/dshReavideo"
#   dsh.profile.bundles 里加上 "dsh-reavideo"
# 然后在该 profile 目录 pnpm install（或手动软链进 node_modules）。

# 非桌面 profile 可以用 CLI：
dsh plugin --profile desktop add /path/to/rea-video/plugins/dshReavideo
dsh plugin --profile desktop add git+https://github.com/WREQI/rea-video.git#path:plugins/dshReavideo
```

然后重启 DSH。打开右侧栏 → 加号 → **更多工具** → **rea-video**。设置里也有一张「rea-video」卡片，点「在侧栏打开」。

### 装完看不到？

按这个顺序查：

1. `dsh --profile desktop --dump-config | grep reavideo` —— 有没有这一行
2. 页面 console 里 `window.__DSH_REAVIDEO_CLIENT__` —— 应该是 `'v1'`，没有说明客户端 bundle 没加载
3. `window.__DSH_REAVIDEO_APPLY__` —— 应该是 `true`，没有说明 `apply` 没被调用
4. 宿主日志里搜 `[dsh-reavideo]` —— 会打出实际用的 upstream 和配置来源

最常见的原因是 `cordis.patch.yml` 里的 `name` 跟包名对不上。对不上时 loader 只 warn 然后跳过，表现就是「装了但没生效，也不报错」。

侧栏打开后地址栏必须是配置里的绝对 http(s) 地址（默认 `https://github.com/JuneYaooo/rea-video`），**绝不能**是 `/dsh-reavideo/upstream`。

---

## 配置

`$DSH_HOME/dsh-reavideo.json`，界面设置卡片会写它。改完刷新页面即生效，不用重启。

```json
{
  "upstream": "https://github.com/JuneYaooo/rea-video",
  "label": "rea-video",
  "initialPath": "/",
  "proxy": false,
  "proxyTimeoutMs": 900000,
  "probeTimeoutMs": 2500
}
```

| 键 | 说明 |
| --- | --- |
| `upstream` | 服务地址。只接受 `http:` / `https:` |
| `label` | 侧栏标签上显示的名字 |
| `initialPath` | 打开时落到哪个路径 |
| `proxy` | 是否走同源反代。侧栏浏览器会拒绝同源地址，**默认关、也请保持关** |
| `proxyTimeoutMs` | 代理超时。对话 SSE / 长任务时页面会挂着，默认 15 分钟 |
| `probeTimeoutMs` | 探测超时 |

配置优先级：内置默认值 → 包内 `reavideo.config.json`（可选）→ `$DSH_HOME/dsh-reavideo.json`。

探测直接打配置的 upstream 根路径。

---

## 宿主路由

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| `GET` | `/dsh-reavideo/config.json` | 读生效配置 + 来源 + 警告 |
| `POST` | `/dsh-reavideo/config.json` | 写补丁（`upstream` / `label` / `initialPath` / `proxy`） |
| `DELETE` | `/dsh-reavideo/config.json` | 删掉用户配置文件，回到默认 |
| `GET` | `/dsh-reavideo/probe[?url=…]` | 探测上游是否活着 |
| `*` | `/dsh-reavideo/upstream/*` | 反向代理（备用；侧栏永不走它） |

另外注册了一个只读工具 `reavideo_status`，Agent 可以直接问「rea-video 起了没」，不用它也不影响侧栏。

---

## 兼容性

- DSH `0.2.2-rc.x`（右侧栏 tab 注册、`useTabInfo`、`settings.section` 都按这个版本的契约写的）
- 零运行时依赖：宿主端只用 `node:` 内建，客户端只 `require('react')`
- 没有构建步骤：`client.js` 就是 `__ModuleLoader__` 懒 CJS 产物，跟 DSH 内置客户端插件同格式

如果 DSH 升级后侧栏打不开，先看 `sidebar.right.pane.tab` 这个 slot key 有没有变。

---

## 许可

本插件 MIT。上游 rea-video 是 Apache-2.0，使用上游本体时请遵守其许可。
