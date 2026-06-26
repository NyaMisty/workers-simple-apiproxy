# simple-apiproxy

[![CI](https://github.com/NyaMisty/workers-simple-apiproxy/actions/workflows/ci.yml/badge.svg)](https://github.com/NyaMisty/workers-simple-apiproxy/actions/workflows/ci.yml)

一个跑在 Cloudflare Workers 上的 **API 鉴权代理**：客户端用统一的 `pre-key` 访问代理，代理从轮转的 API key 池里随机选一把真实 key，按规则改写请求 header / JSON body，再转发给真正的上游 API。配置以 YAML 形式存在 KV 里，通过网页编辑器（pushoo-chan 风格的全屏 Ace 编辑器）在线修改；每个 key 的当天用量统计保存在 Durable Object 中，只保留 1 天，由 cron 定时清理，可在用量监控页面查看。

```
                 pre-key (Authorization: Bearer <pre-key>)
   client  ───────────────────────────►┌──────────┐
                                        │  proxy   │  1× KV read (config)
                                        │ (Worker) │  1× DO write (stats)
                                        └────┬─────┘
              rotating key pool               │  改写 header / JSON body
              {{api_key}} 模板替换             ▼
                                       ┌──────────────┐
                                       │ upstream API │
                                       └──────────────┘
```

## 功能特性

- **随机 / 加权轮转 API key 池**：多把真实上游 key，按 `weight` 做加权随机选择；可选在 429 / 5xx / 连接错误时自动换一把 key 重试（`upstream.retry`）。
- **KV 存 YAML 配置 + 网页编辑器 + 用量监控页**：配置只有一份 YAML，存在 KV 的 `config` 键下。管理入口是**两个端点**，路径都由**配置文件里的 `management` 小节**驱动（不是环境变量）：`GET {management.config_path}` 直接返回编辑器页面（当前配置已内嵌在页面里，无需单独下载），`POST {management.config_path}` 保存编辑后的 YAML（在编辑器里按 Ctrl-S 即向当前页面 URL 提交保存）；`GET {management.monitor_path}` 返回一个自动刷新的当日用量统计页面（表格形式）。**未配置时编辑器位于 worker 根路径 `/`**（监控页则在 `/monitor`），方便首次引导；保存一份配置后，这两个端点会移动到配置里 `management.config_path` / `management.monitor_path` 指定的路径（默认模板用 `/` 与 `/monitor`）。想换路径就改配置里这两个字段再保存即可，无需重新部署。**保存空配置（空白、纯注释、或 `{}`）会重置为未配置的默认状态**——编辑器回到 `/`、显示默认模板，相当于"恢复出厂设置"。
- **替换请求 header**：`headers.set` 注入/覆盖上游请求头，`headers.remove` 删除指定头（Cloudflare 注入的客户端元数据默认也不外泄）。
- **改写上游 URL 查询参数**：`query.set` 在上游 URL 上新增/覆盖查询参数（值支持模板），`query.remove` 在转发前剔除指定参数。处理顺序为：转发客户端原始 query → `remove` → `set`。
- **替换 JSON body 中指定 key（dot-path）**：对 `application/json` 请求体，按 `body.json[].path`（如 `user`、`meta.ref`）写入新值，其它字段保持不变。
- **Durable Object 统计用量**：每个 key 当天的 `total / 2xx / 4xx / 5xx / other / 字节` 实时累计，仅保留当天数据，由每小时 cron 清理旧桶（清理绝不在请求路径上做），可在监控页面（`management.monitor_path`）查看。
- **可选 429 / 5xx 自动换 key 重试**：`upstream.retry` 控制额外重试次数，每次重试重新从池里抽 key。

## 快速开始

> 完整部署指南（含 **Wrangler CLI** 与 **Cloudflare Web 仪表盘手动部署**两种方式、排错表）见 **[DEPLOY.md](./DEPLOY.md)**。下面是最快的 CLI 路径。

### 前置依赖

- Node.js（建议 LTS）与 npm
- Cloudflare 账号，并安装好 wrangler（`npm install` 会一并装上）
- 已执行 `npx wrangler login` 完成登录

### 步骤

1. 安装依赖：

   ```bash
   npm install
   ```

2. 部署（首次部署会**自动创建 KV 命名空间**、通过 `v1` migration 创建 `Stats` Durable Object、注册 cron）：

   ```bash
   npx wrangler deploy
   ```

   > `wrangler.toml` 里 `[[kv_namespaces]]` 只写了 `binding = "CONFIG"`（没写 `id`），wrangler 会自动 provision 一个名为 `<worker-name>-config` 的 KV 命名空间，之后每次部署复用同一个、数据不丢 —— 不需要手动 `kv namespace create`。想 pin 到自建 namespace 再填 `id` / `preview_id` 即可。

   > 如果之后修改了 `wrangler.toml` 里的 DO / KV 绑定，记得重跑 `npm run cf-typegen` 刷新 `Env` 类型。

5. 先用浏览器打开 `https://<你的-worker 域名>/`（注意：**未配置时编辑器在根路径 `/`**；用量监控页在 `/monitor`）。首次访问（尚未保存配置、尚未设置 `admin.password`）时编辑器是开放的，且**当前配置已内嵌在页面里直接载入编辑器**（无需单独下载），直接修改默认模板即可（block 风格 YAML）。在编辑器里按 **Ctrl-S** 保存——它会向**当前页面 URL**（即编辑器端点本身）POST 提交。配置校验通过后会写入 KV，**编辑器随即移动到你刚保存的 `management.config_path`**、监控页移动到 `management.monitor_path`（默认模板分别用 `/` 与 `/monitor`），代理立即生效。编辑器没有单独的下载/上传端点：同一个端点用 `GET` 取页面、用 `POST` 保存；监控页是另一个 `GET` 端点。
   - 想换编辑器/监控页/管理员路径？在配置里改 `management.config_path` / `management.monitor_path` 字段再保存即可，**无需改 `wrangler.toml`、无需重新部署**。
   - 想"恢复出厂设置"？把编辑器内容清空（或只留注释、或写成 `{}`）后 Ctrl-S 保存（**保存空内容即重置为默认**），就会删除 KV 里的配置、回到未配置状态（编辑器重新出现在 `/`）。

## 配置参考

配置是一份 YAML 文档，存在 KV 的 `config` 键下。所有字段、类型、默认值与说明如下：

### 顶层与各小节

| 字段 | 类型 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `management.config_path` | string | `/`（未配置时） | 配置编辑器端点路径。**未配置时为 `/`**（编辑器出现在 worker 根路径，用于首次引导）。该端点用 `GET` 返回编辑器页面（当前配置已内嵌）、用 `POST` 保存编辑后的 YAML。 |
| `management.monitor_path` | string | `/monitor` | 用量监控页端点路径。该端点用 `GET` 返回一个自动刷新（30s）的当日用量统计 HTML 页面（表格形式）。 |
| `admin.username` | string | `admin` | 管理员用户名，HTTP Basic Auth 登录用。 |
| `admin.password` | string | —（首次保存后必填） | 管理员口令，HTTP Basic Auth 登录用。配置保存后所有管理员路由都要求 `admin.username:admin.password` 匹配。 |
| `admin.realm` | string | `simple-apiproxy Editor` | Basic Auth 提示框里显示的 realm 文本。 |
| `auth.type` | `none` \| `header` \| `password` \| `query` | `header` | 客户端鉴权方式。`none` = 开放代理（不校验）；`header` = 在自定义请求头里带 token；`password` = HTTP Basic Auth；`query` = token 放在 URL 查询参数里。**省略时默认 `header`**，因此不带 `type` 的旧配置行为不变。 |
| `auth.header` | string | `authorization` | **（type: header）** 客户端传递 `pre-key` 所用的请求头名称。 |
| `auth.scheme` | string | `bearer` | **（type: header）** `bearer` 表示客户端发 `Bearer <pre_key>`；设为 `""` 则取头里的原始值。 |
| `auth.keys` | string[] | —（至少 1 个） | **（type: header / query）** 接受的客户端 token 列表，客户端用其中任意一个即可。`header` 与 `query` 两种类型都使用此字段。 |
| `auth.param` | string | `token` | **（type: query）** 承载 token 的 URL 查询参数名（客户端调用 `?<param>=<token>`）。 |
| `auth.username` | string | — | **（type: password）** 客户端 Basic Auth 用户名。 |
| `auth.password` | string | — | **（type: password）** 客户端 Basic Auth 口令。 |
| `upstream.base_url` | string | —（必填） | 真实上游 API 的根地址，可含路径前缀；末尾斜杠会被去掉。请求的 path + query 会拼接在其后。 |
| `upstream.retry` | number | `0` | 命中 429 / 5xx / 连接错误时的额外重试次数（每次重新抽 key）。设为 0 即不重试。 |
| `api_keys[].key` | string | —（必填） | 真实上游 API key。 |
| `api_keys[].name` | string | `key-<序号>` | 该 key 的显示名，用于统计归因与 `{{api_key_name}}` 模板。 |
| `api_keys[].weight` | number | `1` | 加权随机的权重，必须 > 0。 |
| `api_keys[].extra` | mapping | — | 可选的字段映射；其中的字段可在模板里用 `{{extra.<field>}}` 引用（取自本次抽中的那把 key）。 |
| `headers.set` | map<string,string> | — | 注入 / 覆盖上游请求头，值支持模板变量。 |
| `headers.remove` | string[] | — | 转发前要删除的请求头名称。 |
| `query.set` | map<string,string> | — | 转发前在**上游 URL** 上新增 / 覆盖的查询参数，值支持模板变量（如 `{{api_key}}`、`{{extra.<field>}}`）。 |
| `query.remove` | string[] | — | 转发前从上游 URL 上剔除的查询参数名。 |
| `body.json[].path` | string | —（必填） | 请求体里的 dot-path（如 `user`、`meta.ref`）。仅对 `application/json` 生效。 |
| `body.json[].value` | string | `""` | 写入该 path 的新值，支持模板变量。 |

> 说明：除上述字段外，代理会按 RFC 7230 剥离 hop-by-hop 头，并默认不外泄 `cf-*`、`true-client-ip` 等 Cloudflare 注入的客户端元数据。
>
> **各小节均可省略**：除 `api_keys` 必填外，其它小节全部可选——**省略整个 `auth` 小节等价于开放代理**（不校验客户端，相当于 `auth.type: none`；但只要写了 `auth`，`type` 仍默认为 `header`）；**省略整个 `admin` 小节等价于开放编辑器**（无 Basic Auth，用于首次引导），`admin.realm` 任何时候都可省略；省略 `management` 时 `management.config_path` 默认为 `/`、`management.monitor_path` 默认为 `/monitor`；省略 `headers` / `query` / `body` 则对应维度不做改写。
>
> **URL 查询参数改写顺序**：上游 URL 的查询串由「先转发客户端原始 query」→「`query.remove` 删除指定参数」→「`query.set` 套模板后新增/覆盖」三步构成，与 `headers` 的 remove→set 顺序一致。

### 最小完整示例

```yaml
# 管理端点路径。未配置时编辑器在 "/"，监控页在 "/monitor"。
# 保存空配置（空白/纯注释/{}）会重置回未配置状态（编辑器回到 "/")。
management:
  config_path: "/"
  monitor_path: "/monitor"

admin:
  username: "admin"
  password: "change-me-admin-password"
  realm: "simple-apiproxy Editor"

auth:
  type: "header"
  header: "authorization"
  scheme: "bearer"
  keys:
    - "client-pre-key-1"

upstream:
  base_url: "https://api.openai.com"
  retry: 0

api_keys:
  - key: "sk-real-api-key-aaaa"
    name: "acct-1"
    weight: 1
    extra:                  # 可选；字段可在模板里用 {{extra.<field>}} 引用，如 {{extra.org_id}}
      org_id: "org-111"
  - key: "sk-real-api-key-bbbb"
    name: "acct-2"
    weight: 1

headers:
  set:
    authorization: "Bearer {{api_key}}"
  remove:
    - "x-debug"

query:                            # 改写上游 URL 的查询参数（可省略整段）
  set:                            # 新增 / 覆盖这些参数（值支持模板，如 {{api_key_name}} / {{extra.<field>}}）
    ref: "{{api_key_name}}"
  remove:                         # 转发前剔除这些参数（可省略）
    - "debug"

body:
  json:
    - path: "user"
      value: "{{api_key_name}}"
```

## 客户端鉴权方式

`auth.type` 决定客户端如何向代理证明身份（注意：这与管理员/编辑器的 Basic Auth 是两回事，后者由 `admin.username` / `admin.password` 控制）：

- **`type: "none"`** — 开放代理，不校验客户端。任何请求都直接转发。
  ```bash
  curl https://<worker 域名>/<路径>
  ```
- **`type: "header"`**（默认）— 客户端在自定义请求头（`auth.header`，默认 `authorization`）里携带 token，可选带 scheme（`auth.scheme`，默认 `bearer`），token 须在 `auth.keys` 列表中。
  ```bash
  curl -H "Authorization: Bearer <token>" https://<worker 域名>/<路径>
  ```
- **`type: "password"`** — HTTP Basic Auth，客户端用 `auth.username` / `auth.password` 登录。
  ```bash
  curl -u <user>:<pass> https://<worker 域名>/<路径>
  ```
- **`type: "query"`** — 客户端把 token 放在 URL 查询参数里（参数名由 `auth.param` 指定，默认 `token`），token 须在 `auth.keys` 列表中。需要同时配置 `auth.param` 与 `auth.keys`。
  ```bash
  curl 'https://<worker 域名>/<路径>?token=<token>'
  ```
  > **注意：URL query 默认会原样转发给上游**。如果你不希望上游看到这个鉴权参数，请把它加进 `query.remove`（见上文 [URL 查询参数改写](#配置参考)），例如 `query.remove: ["token"]`，这样它在转发前就会被剔除。

> **向后兼容**：`auth.type` 省略时默认为 `header`，因此既有的不带 `type` 的配置行为完全不变（等价于显式写 `type: "header"`）。

## 管理端点

下面的 `{management.config_path}` / `{management.monitor_path}` 即配置里 `management` 小节下的两个字段：**未配置时** `config_path` 为 `/`、`monitor_path` 为 `/monitor`。所有管理端点在 `admin.password` 设置后均要求 HTTP Basic Auth。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `{management.config_path}` | 编辑器页面（pushoo-chan 风格的全屏 Ace 编辑器，monokai 主题 + yaml 模式），**当前 YAML 配置已内嵌在页面里直接载入编辑器**（无需单独下载）。 |
| POST | `{management.config_path}` | 校验并保存请求体里的 YAML（编辑器 Ctrl-S 即向当前页面 URL 提交）。**空内容（空白/纯注释/`{}`）会重置为未配置的默认状态**（编辑器回到 `/`）。 |
| GET | `{management.monitor_path}` | 用量监控页（HTML，30s 自动刷新），展示当天（UTC）每个 key 的 `total / 2xx / 4xx / 5xx / other / 字节入 / 字节出` 表格，数据来自 Durable Object。 |
| 其它方法 / 路径 | `/*` | 转交给代理处理（`GET {worker}/<路径>`）。 |

> 说明：编辑器是**单一端点**，没有单独的下载/上传接口——同一个 `{management.config_path}` 用 `GET` 返回页面（配置内嵌）、用 `POST` 保存。用量监控页是另一个独立的 `GET` 端点 `{management.monitor_path}`。

## 模板变量

`headers.set` 的值、`query.set` 的值和 `body.json[].value` 都支持下面的 `{{变量}}` 占位符，会在每次请求时用当前抽中的 key 与请求上下文替换：

| 变量 | 含义 |
| --- | --- |
| `{{api_key}}` | 本次从池中抽中的真实上游 API key。 |
| `{{api_key_name}}` | 所抽中 key 的 `name`（用于上游打标 / 统计归因）。 |
| `{{extra.<field>}}` | 本次抽中 key 的 `extra` 映射里的字段，用 dot-path 引用（如 `{{extra.org_id}}`、`{{extra.a.b}}`，数字/布尔会字符串化）。若该 key 无 `extra` 或字段缺失，占位符原样保留。 |
| `{{pre_key}}` | 客户端本次提交的 pre-key（一般上游用不到，留作扩展）。 |
| `{{request_id}}` | 本次请求的 UUID（每次请求新生成，便于追踪）。 |
| `{{timestamp}}` | 请求开始时的 Unix 毫秒时间戳。 |

**未知变量保持原样**：写错的占位符不会被清空，而是原样透传，方便发现配置错误。

## 使用示例

部署并保存配置后，客户端像调用真实上游一样调用代理，只需把鉴权头换成你签发的 pre-key：

```bash
curl -i -H "Authorization: Bearer <你的 pre-key>" https://<worker 域名>/<路径>
```

代理的处理流程：

1. 按 `auth.type` 校验客户端身份（见 [客户端鉴权方式](#客户端鉴权方式)）：`none` 直接放行；`header` 从 `auth.header` 指定的头取出 token 与 `auth.keys` 比对；`password` 校验 Basic Auth 的 `auth.username:auth.password`；`query` 从 URL 的 `?auth.param=` 取出 token 与 `auth.keys` 比对。不匹配返回 401。
2. 从 `api_keys` 按 `weight` 加权随机抽一把真实 key。
3. 按 `headers.set` 注入 / 覆盖请求头（如把 `authorization` 换成 `Bearer <真实 key>`），按 `headers.remove` 删除指定头。
4. 改写上游 URL 查询串：先转发客户端原始 query，按 `query.remove` 删除指定参数，再按 `query.set` 套模板新增 / 覆盖参数。
5. 若是 `application/json` 请求体，按 `body.json` 的 dot-path 改写对应字段。
6. 转发到 `upstream.base_url + 原始 path`（query 已在上一步改写好），把上游响应原样回传。
7. 命中 429 / 5xx / 连接错误时，若 `upstream.retry > 0`，换一把 key 重试。

## 用量统计

- **查看入口**：`GET {management.monitor_path}`（未配置时即 `GET /monitor`），返回一个自动刷新（30s）的 HTML 监控页，受 HTTP Basic Auth 保护（匹配 `admin.username:admin.password`）。
- **展示内容**：当天（UTC）每个 key 的统计表格，每个 key 包含 `total` / `2xx`(ok) / `4xx`(err4xx) / `5xx`(err5xx) / `other`(3xx 等) / `bytesIn`（请求体大小，来自 content-length） / `bytesOut`（响应体大小）。统计直接在 Durable Object 服务端渲染进页面，无需额外接口。
- **保留期**：只保留**当天**数据。每小时的 cron trigger（`scheduled` 处理器）调用 DO 的 `/purge`，删除所有早于今天的日桶，保证用量数据最多留存 1 天。
- **性能**：每次代理请求只产生 1 次 DO 写入（计数通过 `ctx.waitUntil` 异步执行，不阻塞响应）；监控页读取也是 1 次 DO 请求。

页面用浏览器直接打开 `{management.monitor_path}` 即可，无需 curl。

## 开发命令

| 命令 | 说明 |
| --- | --- |
| `npm run dev` | `wrangler dev` 本地启动开发服务器。 |
| `npm run deploy` | `wrangler deploy` 部署到 Cloudflare。 |
| `npm test` | 用 vitest（workerd 运行时）跑全部测试。 |
| `npm run typecheck` | `tsc --noEmit` 类型检查。 |
| `npm run cf-typegen` | `wrangler types` 生成 `Env` 等类型；**改完 `wrangler.toml` 的绑定后请重跑**。 |

## 安全说明

- 管理员认证采用 **HTTP Basic Auth**（浏览器原生弹窗）：`admin.password` 在**首次保存配置后必填**，之后所有管理员路由（编辑器页面 `GET {management.config_path}`、保存 `POST {management.config_path}`、监控页 `GET {management.monitor_path}`）都要求 `admin.username:admin.password` 匹配。引导：首次、尚无配置或尚未设置 `admin.password` 时编辑器与监控页是开放的，以便写入第一份配置并设置口令。
- pre-key 校验与 admin 口令校验均使用 **constant-time 比较**，避免计时侧信道。
- 默认剥离 hop-by-hop 头，且不向上游外泄 `cf-*`、`true-client-ip` 等 Cloudflare 注入的客户端元数据。
- **不要把真实配置 / API key / 口令提交进仓库**。建议将敏感值用 `wrangler secret` 管理或妥善保管；本仓库的配置完全运行时存放在 KV，源码里只有占位模板。

## 测试

执行 `npm test` 即可，使用 vitest 的 workerd 运行时池，覆盖范围包括：

- keypool 加权随机分布
- 模板变量替换（含未知变量保持原样）
- JSON body 的 dot-path 改写（jsonpath）
- 配置解析与校验（含各类错误分支）
- pre-key 鉴权（auth 模块）
- `buildUpstreamRequest` 的 header set/remove 与 JSON body 改写
- Stats Durable Object 的计数与 1 天保留 / 清理
- 路由分发与管理员鉴权（router / admin API）
- `scheduled` cron 触发器调用 `/purge` 清理旧桶
