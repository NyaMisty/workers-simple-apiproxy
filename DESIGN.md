# simple-apiproxy 架构设计

> 本文件描述 `src/` 这一扁平包的整体架构，以及包内每个模块的职责。`src/` 下没有更深的子包，因此本文档即为本层的完整设计说明，不展开到代码行级细节。

## 1. 概述

simple-apiproxy 是一个部署在 Cloudflare Workers 上的 **API 认证代理**。它在客户端与真实上游 API 之间充当中间层，核心数据流为：

```
client --(认证凭证)--> proxy --(随机选择的 API key + header/query/JSON body 替换)--> 真实上游 API
```

客户端认证由 `auth.type` 决定，支持四种模式：

- `none` —— 开放代理，不做任何校验。
- `header` —— token 放在自定义 header 中（配合 `auth.header` / `auth.scheme` / `auth.keys`）；**省略 `type` 时的默认值**（向后兼容）。
- `password` —— HTTP Basic Auth（配合 `auth.username` / `auth.password`）。
- `query` —— token 放在 URL 查询参数中（配合 `auth.param` / `auth.keys`）。

本项目满足以下 5 条核心需求：

1. **随机选择 key**：每次请求从配置的 key 池中按权重随机挑选一把上游 API key。
2. **KV 存配置**：全部配置以一份 YAML 文档存放在 KV 的 `config` key 中。
3. **YAML + Web 配置编辑器**：`GET {management.config_path}` 返回 pushoo-chan 风格的全屏 Ace 编辑器（monokai 主题 + yaml 模式，jQuery 3.6.0 + Ace 1.4.14 经 cdnjs 加载，Ctrl-S 保存），可在浏览器中校验并保存配置。鉴权为浏览器原生 HTTP Basic Auth 提示（编辑器内无密码框）。**未配置**（KV 中无 config）时编辑器默认位于 `/`；一旦保存配置，编辑器移至 YAML 中的 `management.config_path`（从而把 `/` 让给代理）。另有 `management.monitor_path`（默认 `/monitor`）提供用量监控页面。
4. **替换 header、查询参数与 JSON body**：对上游请求可按规则设置/移除 header，可改写上游 URL 的查询参数，并可按 dot-path 改写 JSON body 字段。
5. **Durable Object 存储 1 天用量统计**：按 UTC 日期分桶记录每个 key 的调用量，保留窗口为 1 天。

## 2. 总体架构

```
                      ┌──────────────────────────────┐
   client request ──▶ │  Worker entry (index.ts)     │
                      │  fetch() / scheduled()       │
                      └──────────────┬───────────────┘
                                     ▼
                      ┌──────────────────────────────┐
                      │  router.ts                   │  路由分发
                      │  {config_path}/*  /<proxy>   │
                      │  {monitor_path}              │
                      └──┬───────────────┬───────────┘
            admin path   │               │  proxy path
       (config_path /    │               │
        monitor_path)    │               │
              ┌──────────┘               └──────────┐
              ▼                                     ▼
   ┌────────────────────┐               ┌────────────────────────┐
   │ editor.ts          │               │ proxy.ts               │
   │ 全屏 Ace 编辑器     │               │ 核心代理逻辑            │
   │ monitor.ts         │               │  ┌─ config.ts (KV)     │
   │ 用量监控页 HTML     │               │  ├─ auth.ts (客户端认证)  │
   └────────────────────┘               │  ├─ keypool.ts (随机)  │
                                        │  ├─ keypool.ts (随机)  │
                                        │  ├─ template.ts        │
                                        │  ├─ jsonpath.ts        │
                                        │  └─ fetch 上游          │
                                        └────────────┬───────────┘
                                                     │
                          ┌──────────────────────────┼──────────────────────┐
                          ▼                          ▼                      ▼
                ┌──────────────────┐   ┌─────────────────────┐   ┌──────────────────┐
                │ CONFIG (KV)      │   │ Stats Durable Object│   │ 真实上游 API     │
                │ key: "config"    │   │ idFromName("global")│   │ (base_url)       │
                │ YAML 配置        │   │ SQLite / 1 天统计    │   │                  │
                └──────────────────┘   └─────────────────────┘   └──────────────────┘
```

模块职责一览：

| 模块 | 职责 |
|------|------|
| `config.ts` | YAML 配置的解析、校验、默认值；KV 读写（key 名 `config`）。 |
| `auth.ts` | 客户端认证 `authenticateClient`：按 `auth.type` 分派（none 始终通过；header 取 header+scheme 与 `auth.keys` constant-time 比对；query 从 URL 的 `?auth.param=` 取 token 与 `auth.keys` 比对；password 解析 HTTP Basic Auth 与 `auth.username`/`auth.password` 比对），返回 `{valid, identity}`（identity 即用于 `{{pre_key}}` 模板的 token/用户名/空串）。同时提供 admin 的 HTTP Basic Auth（`checkBasicAuth` / `basicAuthChallenge`，返回 `WWW-Authenticate: Basic`）。 |
| `keypool.ts` | 从 key 池中按权重加权随机选择一把上游 key。 |
| `template.ts` | `{{变量}}` 模板替换，用于 header/query/body 值的灵活注入。 |
| `jsonpath.ts` | JSON body 的 dot-path（`a.b[0].c`）解析与 set/get。 |
| `proxy.ts` | 代理核心：构造上游请求、重试、流式返回响应、记录统计。 |
| `stats-do.ts` | Durable Object：按 UTC 日分桶记录用量，提供 increment/snapshot/purge。 |
| `editor.ts` | 全屏 Web 配置编辑器 HTML（pushoo-chan 风格，Ace 1.4.14 + monokai + yaml，经 cdnjs 加载 jQuery 3.6.0）。 |
| `monitor.ts` | 用量监控页 HTML（`getMonitorHtml`）：服务端渲染的统计仪表盘，按 key 列出 total / 2xx / 4xx / 5xx / other / bytesIn / bytesOut，深色主题，30s meta 自动刷新。 |
| `router.ts` | 路由分发与 admin 处理。编辑器为**单端点**：`GET {management.config_path}` 返回编辑器页面（配置在服务端内嵌）、`POST {management.config_path}` 保存 YAML（空 body 重置为默认）；另有 `GET {management.monitor_path}` 返回监控页（无独立的 `{path}/stats` JSON 端点）。两个路径取自配置中的 `management.config_path`（默认 `/`）与 `management.monitor_path`（默认 `/monitor`）；HTTP Basic Auth。 |
| `index.ts` | Worker 入口：`fetch()` 转路由、`scheduled()` 触发 DO 清理，并导出 `Stats` 类。 |

## 3. 请求生命周期

一次被代理调用的完整步骤：

1. **读取配置（1 次 KV read）**：`loadConfig` 从 KV 读取并解析 YAML。
2. **校验客户端认证**：调用 `authenticateClient`，按 `auth.type` 分派——`none` 始终放行；`header` 按 `auth.header` + `auth.scheme` 提取 token，constant-time 比对 `auth.keys` 列表；`query` 从 URL 的 `?auth.param=`（默认 `token`）取 token 并 constant-time 比对 `auth.keys`；`password` 解析 HTTP Basic Auth 与 `auth.username` / `auth.password` 比对；不通过返回 `401`。返回的 `identity` 用于填充 `{{pre_key}}` 模板变量：header 模式为提交的 token、query 模式为该参数携带的 token、password 模式为用户名、none 模式为空串。
3. **缓存请求 body**：对带 body 的方法，`arrayBuffer()` 读一次缓存，供换 key 重试时重新套模板（响应仍然流式）。
4. **随机选 key**：`pickKey` 按 `weight`（默认 1）加权随机挑选一把上游 key。
5. **构造上游请求**：
   - **URL**：`base_url + 原始 path`，查询串按「转发客户端原始 query → `query.remove` → `query.set`（套模板）」顺序构建。
   - **header**：拷贝客户端 header（剔除 hop-by-hop 与 CF 注入头），应用 `headers.remove`，再用套过模板的 `headers.set` 覆盖。
   - **JSON body**：当 `content-type` 含 `application/json` 且配置了 `body.json` 规则时，按 dot-path set 值并重新序列化；否则透传原始字节。
   - `redirect: "manual"`，透明转发不吞 401/重定向。
6. **fetch 上游**：失败 / `429` / `5xx` 时按 `upstream.retry` 换另一把 key 重试（最多 `retry + 1` 次）。
7. **流式返回响应**：直接把上游 `Response` 回给客户端。
8. **记录统计（1 次 DO write）**：通过 `ctx.waitUntil` 异步写入，不阻塞响应；记录所选 key 名、状态码分类、出入字节数。

## 4. 配置设计（KV）

配置以 YAML 文本存放在 KV 的 `config` key 中。顶层字段与默认值：

| 字段 | 说明 | 默认值 |
|------|------|--------|
| `management.config_path` | 配置编辑器 / admin API 的路径前缀（规范化：补前导 `/`、去尾斜杠） | `/`（仅当未保存任何配置时；保存后必须显式写 `management.config_path`） |
| `management.monitor_path` | 用量监控页的路径前缀（规范化：补前导 `/`、去尾斜杠） | `/monitor` |
| `admin.username` | Web 编辑器 / admin API 的 HTTP Basic Auth 用户名 | `admin` |
| `admin.password` | Web 编辑器 / admin API 口令（HTTP Basic Auth） | 首次保存前为空（bootstrap 允许访问） |
| `admin.realm` | HTTP Basic Auth 质询的 realm | `simple-apiproxy Editor` |
| `auth.type` | 客户端认证类型（`none` \| `header` \| `password` \| `query`）；未知值回退为 `header` | `header`（省略时默认，向后兼容） |
| `auth.header` | （type: `header`）承载 token 的请求头名 | `authorization` |
| `auth.scheme` | （type: `header`）凭证前缀（`bearer` → 去掉 `Bearer `；`""` → 原值） | `bearer` |
| `auth.keys` | （type: `header` / `query`）受 token 列表（至少 1 条） | 无默认，type 为 `header` 或 `query` 时必填 |
| `auth.param` | （type: `query`）承载 token 的 URL 查询参数名 | `token` |
| `auth.username` | （type: `password`）HTTP Basic Auth 用户名 | 无默认，type 为 `password` 时必填 |
| `auth.password` | （type: `password`）HTTP Basic Auth 口令 | 无默认，type 为 `password` 时必填 |
| `upstream.base_url` | 真实上游 API 根（http/https，结尾斜杠会被去尾） | 无默认，必填 |
| `upstream.retry` | 429/5xx/连接错误时的额外重试次数 | `0` |
| `api_keys` | 上游 key 池（每项含 `key` / `name` / `weight`；`name` 默认 `key-N`、`weight` 默认 `1`；可选 `extra` 映射，字段可用 `{{extra.<path>}}` 模板按 dot-path 引用，取自本次抽中的 key，缺失则占位符原样保留） | 必填，至少 1 条 |
| `headers.set` | 覆盖写入上游的 header（值支持模板） | 可选 |
| `headers.remove` | 从上游请求中剔除的 header 名列表 | 可选 |
| `query.set` | 在上游 URL 上新增/覆盖的查询参数（值支持模板） | 可选 |
| `query.remove` | 从上游 URL 上剔除的查询参数名列表 | 可选 |
| `body.json` | JSON body 改写规则（`path` + `value`，value 支持模板） | 可选 |

保存时服务端用 `js-yaml` 重新解析并校验，非法 YAML / 缺失必填项会被拒绝（返回 400），永不会写入 KV。

**认证字段校验**：`auth.type` 为 `header` 时要求 `auth.keys` 至少 1 条；为 `query` 时要求 `auth.param`（默认 `token`）非空且 `auth.keys` 至少 1 条；为 `password` 时要求 `auth.username` + `auth.password` 非空；为 `none` 时无要求；未知 `type` 回退为 `header`（因此需满足 header 的 keys 要求）。

**重置为默认**：上传一份**空配置**（空白、仅注释、或 `{}`）会被 `isEmptyConfig()` 判定为空，此时**不写入**而是**删除** KV 中的 `config`，使整个代理回到"未配置"的默认状态——编辑器重新出现在 `/`、监控页回到 `/monitor`。这提供了一条从 Web UI 一键重置的路径。

**各小节均为可选（仅 `api_keys` 必填）**：`normalize` 在取各子节时统一用 `?? {}` 兜底，因此省略任意小节都不会报错——**省略整个 `auth` 等价于开放代理**（`authPresent` 为 false 时 `type` 直接取 `none`；但只要写了 `auth`，`type` 仍默认 `header`，保持向后兼容）；**省略整个 `admin` => 开放编辑器**（`admin.password` 为 `undefined`，bootstrap 即放行）；`management.config_path` 省略时 `normalizePath(null, "/")` 回退为 `/`、`management.monitor_path` 省略时回退为 `/monitor`；`admin.realm` 任何时候可省略（默认 `simple-apiproxy Editor`）；省略 `headers` / `query` / `body` 即不触发改写。

**编辑器保存失败时回显真实错误**：`POST {management.config_path}` 校验失败时服务端在响应体里返回 `ConfigError` 的具体文案（如 `Invalid YAML: api_keys must contain at least one entry`），前端 Ctrl-S 的 `alert` 直接弹出该响应体文本，而非 `[object Object]`，便于用户定位配置问题。

## 5. 模板替换

`headers.set`、`query.set` 与 `body.json[].value` 的字符串值支持以下 `{{变量}}`：

| 变量 | 含义 |
|------|------|
| `{{api_key}}` | 本次随机选中的真实上游 API key |
| `{{api_key_name}}` | 所选 key 的 `name`（用于打标/统计归因） |
| `{{extra.<path>}}` | 本次抽中 key 的 `extra` 映射字段，按 dot-path 解析（如 `{{extra.org_id}}`、`{{extra.a.b}}`，叶子为标量时字符串化）；占位符针对**本次抽中的 key** 解析，无 `extra` 或字段缺失则原样保留 |
| `{{pre_key}}` | 客户端提交的凭证：header 模式为 token、password 模式为用户名、none 模式为空串（见 `authenticateClient` 的 `identity`） |
| `{{request_id}}` | 本次请求的 UUID（便于链路追踪） |
| `{{timestamp}}` | 请求开始时的 Unix 毫秒时间戳 |

未知变量保持原样（不替换），便于让配置错误显式可见。

## 6. 替换规则（Rewriting）

- **header**
  - `headers.set`：覆盖写入指定 header，值先套模板。
  - `headers.remove`：从转发请求中删除指定 header（大小写不敏感）。
  - 此外始终剔除 hop-by-hop 头（RFC 7230）与 Cloudflare 注入的客户端元数据头（如 `cf-*`、`true-client-ip`）。
- **query（URL 查询参数）**
  - 上游 URL 的查询串按固定顺序构建：**先转发客户端原始 query**，再应用 **`query.remove`** 删除指定参数，最后用 **`query.set`**（值先套模板）新增 / 覆盖参数（与 header 的 remove→set 顺序一致）。
  - 典型用途：注入打标参数（如 `ref: "{{api_key_name}}"`）、剔除只属于客户端的参数（如 `debug`），或在 `auth.type: "query"` 时把鉴权参数加入 `query.remove` 以免透传给上游。
- **body（`body.json`）**
  - 仅当请求 `content-type` 为 `application/json` 时生效；其余 body 原样透传。
  - 每条规则形如 `{ path, value }`，`path` 为 dot-path（支持对象键与数组下标，如 `a.b[0].c`），`value` 先套模板再写入。
  - 若 body 不是 JSON 对象（解析失败/标量），该 body 透传不改写。

## 7. 用量统计 Durable Object（Stats DO）

- **实例**：单实例，固定 `idFromName("global")`，底层为 SQLite 存储。
- **分桶**：按 UTC 日期分桶，key 形如 `d:YYYY-MM-DD`，值为 `{ keyName: KeyStat }` 的映射。
- **每个 KeyStat**：`total` / `ok`(2xx) / `err4xx` / `err5xx` / `other`(3xx 等) / `bytesIn` / `bytesOut`。
- **保留窗口**：**仅保留 1 天**。
- **清理策略**：**请求路径上不做任何清理**。清理只发生在 cron trigger（每小时，`crons = ["7 * * * *"]`）触发的 `scheduled()` → DO `POST /purge`，删除所有早于今天的桶。此设计严格遵守 CLAUDE.md "清理类的任务不要在 request 的时候做，优先使用 cron trigger"。
- **DO 路由**：`POST /increment`（写一条）、`GET /stats`（返回今日快照）、`POST /purge`（cron 清理）。

## 8. 资源预算

- 每次 api call 最多触发 **1 次 KV read**（读配置）+ **1 次 Durable Object write**（写统计）。
- **配置只读一次**：`router.ts` 在入口用 `tryLoadConfig` 做一次 best-effort 加载（同时用于解析 `management.config_path` / `management.monitor_path` 与鉴权），再把已加载的 `loaded` 直接传给 `proxyRequest`，代理侧**不再发起第二次 KV read**。
- 统计写入通过 `ctx.waitUntil` 异步执行，不阻塞响应返回。
- cron 每小时触发一次 DO purge，与请求路径解耦。

## 9. 管理与编辑器

整个 admin / 编辑器界面都挂在**配置驱动**的路径前缀下——即 YAML 配置中的 `management` 小节（由 `config.ts` 的 `normalizePath` 规范化：补前导 `/`、去尾斜杠）：`management.config_path`（编辑器端点）与 `management.monitor_path`（监控页端点）。`router.ts` 在每次请求开始时 best-effort 加载一次配置，`configPath = loaded.cfg?.management.config_path ?? "/"`、`monitorPath = loaded.cfg?.management.monitor_path ?? "/monitor"`。

- **未配置（KV 中无 config）**：`management.*` 取不到值，编辑器前缀默认为 `/`、监控页前缀默认为 `/monitor`，编辑器出现在根路径、监控页在 `/monitor`，方便首次设置。此时根下保留 `/`（`GET` 出页面 / `POST` 存配置）与 `/monitor`（监控页）两个 admin 端点，其余 `/*` 全部走代理（不再有 `/download`、`/upload` 占用根命名空间，根下可用于代理的路径更多）。
- **已配置**：一旦保存了配置，编辑器移至 YAML 中显式写出的 `management.config_path`（如 `/config`），监控页移至 `management.monitor_path`（默认 `/monitor`），从而把 `/` 完整让给代理转发。

> **设计说明**：管理路径**不**再来自任何环境变量（`wrangler.toml` 中已无 `[vars]`）。把它们放进 KV 配置里之所以可行，是因为 `tryLoadConfig` 用一次 KV read 就同时得到"是否有配置"与"路径是什么"——未配置时回退到默认 `/` 与 `/monitor`，不会产生循环依赖。

- `GET {management.config_path}`：返回编辑器页面，且**当前配置在服务端直接内嵌进 HTML**（`getEditorHtml(configYaml)` 把 YAML 经 JSON 转义、`<` 转义后注入页面），前端用内嵌的 YAML 初始化 Ace，无需任何额外的 AJAX 拉取（不再有 `/download`）。编辑器是 **pushoo-chan 风格的全屏 Ace 编辑器**：monokai 主题 + yaml 模式，jQuery 3.6.0 与 Ace 1.4.14 经 **cdnjs** 加载，`Ctrl-S`（Mac 为 `Command-S`）保存并 `alert` 结果。**没有密码输入框** —— 鉴权完全交给浏览器原生 HTTP Basic Auth。
- `POST {management.config_path}`：保存编辑后的 YAML（与页面**同一端点**）。页面在 Ctrl-S 时把内容 POST 回 `window.location.pathname`——也就是它当初被服务出来的那个 URL。服务端用 `js-yaml` 解析校验，非法 YAML 返回 400、不落盘（不再有 `/upload`）。**提交空 body**（`isEmptyConfig` 判定为空）则**删除** KV 中的 config，重置为默认未配置状态（编辑器回到 `/`）。
- `GET {management.monitor_path}`：返回用量监控页（见下文「监控页」小节）。
- **鉴权（HTTP Basic Auth）**：一旦配置中设置了 `admin.password`，所有 admin 路由都要求 `Authorization: Basic ...` 与 `admin.username` / `admin.password` 匹配（`checkBasicAuth`，constant-time 比对）；不通过则返回 `401` + `WWW-Authenticate: Basic realm="<admin.realm>", charset="UTF-8"`，触发浏览器原生账号密码弹窗。
- **Bootstrap**：KV 中无配置、或 `admin.password` 未设置时，编辑器是**开放**的，从而能写入第一份配置（含 `admin.password`）。配置损坏（解析失败）时同样视为开放，以便修复。
- **客户端认证比对**：`authenticateClient` 按 `auth.type` 分派（none / header / query / password），所有字符串比较均使用 `constantTimeEqual`（constant-time），避免泄露 key 长度或因提前命中导致的时序差异。

### 9.1 监控页（monitor）

`GET {management.monitor_path}`（默认 `/monitor`）返回一个**服务端渲染**的用量仪表盘（`monitor.ts` 的 `getMonitorHtml(date, stats)`）：

- **数据来源**：渲染时对 Stats Durable Object 做一次 `GET /stats` 读取（页面加载 = 1 次 DO read），把当日快照直接拼进 HTML，**无客户端 fetch / AJAX**。
- **按 key 列表**：每个 key 一行，列出 `total` / `2xx` / `4xx` / `5xx` / `other`（3xx 等） / `bytesIn`（↑ 入） / `bytesOut`（↓ 出），并显示日期与总调用量。
- **深色主题**：GitHub 风格暗色配色，等宽数字。
- **30s 自动刷新**：通过 `<meta http-equiv="refresh" content="30">` 让浏览器每 30 秒重新加载该页，从而刷新统计数字。
- **鉴权**：与编辑器相同的 HTTP Basic Auth（一旦配置了 `admin.password`，监控页同样要求 `Authorization: Basic ...`）。

## 10. 路由表

`{management.config_path}` 取自 YAML 配置、`{management.monitor_path}` 默认 `/monitor`；**未配置**时编辑器默认为 `/`（位于根路径）。

| 方法 | 路径 | 处理 |
|------|------|------|
| GET | `{management.config_path}`（或 `{config_path}/`、`{config_path}/index.html`） | 返回全屏 Ace 编辑器 HTML，**当前配置在服务端内嵌进页面** |
| POST | `{management.config_path}` | 校验并保存 YAML（页面 POST 回 `window.location.pathname`；非法返回 400；空 body 则删除 KV 重置为默认） |
| GET | `{management.monitor_path}` | 返回用量监控仪表盘（服务端从 Stats DO 渲染，30s 自动刷新） |
| * | `/*`（其余所有） | 代理到上游 |

> **根路径特例**：当 `management.config_path` 为 `/`（未配置）时，`/`（`GET` 出编辑器页面 / `POST` 存配置）、`/index.html` 这几个根级路径属 admin，`/monitor` 提供监控页，其他所有路径走代理（根下不再保留 `/download`、`/upload`，可用于代理的根级路径更多）。一旦保存配置，编辑器整体移到 `{management.config_path}` 前缀下、监控页移到 `{management.monitor_path}` 下，`/` 即完全用于代理。

## 11. 关键设计决策与取舍

- **请求 body 缓存一次以支持换 key 重试**：带 body 的请求先 `arrayBuffer()` 读一次缓存，使每次重试都能用新 key 重新套模板；而响应则保持流式回传，避免一次性缓冲整个上游响应。
- **`redirect: "manual"` 透明转发**：不自动跟随重定向，避免吞掉上游 401 或在鉴权重定向场景下泄露真实 key。
- **header 注入通过模板实现**：用 `{{api_key}}` 等占位符让注入位置/格式完全由配置决定（如 `Bearer {{api_key}}` 或自定义头），而非硬编码鉴权方式。
- **加权随机（`weight` 默认 1）**：用 `crypto.getRandomValues` 做无偏加权抽样，支持多账号按比例分流。
- **DO 统计为单实例**：用固定 `idFromName("global")` 做简单全局聚合；对个人 / 中小规模用量足够，避免了多实例分片带来的复杂度。
- **清理只在 cron**：把所有清理负担移出请求路径，确保请求预算稳定（1 KV read + 1 DO write），严格遵守 CLAUDE.md 规则。
