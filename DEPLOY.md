# 部署指南 (DEPLOY)

两种部署方式：**A. Wrangler CLI（推荐）** 和 **B. Cloudflare Web 仪表盘手动部署**。
功能完全一致，差别只在「谁来打包 / 谁来建绑定」。

---

## 前置条件

- 一个 Cloudflare 账号（[注册](https://dash.cloudflare.com/sign-up)）。
- Node.js 18+（本仓库在 Node 22 上开发）。
- 本仓库源码 + `npm install` 已执行（`wrangler` 装在 devDependencies 里，无需全局安装）。

```bash
npm install
```

> 部署前先在本地确认能跑通：`npm run typecheck && npm test`（63 个测试）。

---

## 方式 A — Wrangler CLI（推荐）

一条命令搞定打包、上传、KV 绑定、Durable Object 创建、cron 触发器。

### 1. 登录

```bash
npx wrangler login          # 浏览器里授权（OAuth）
npx wrangler whoami         # 确认账号 / 账户
```

> 你账号下有多个账户（account）时，需要把目标 `account_id` 写进 `wrangler.toml`（见下）。单账户可省略。

### 2. 部署

```bash
npx wrangler deploy
```

这一步会：
- 用 esbuild 把 `src/`（多文件 TS）打包成**单个** worker；
- **自动创建 KV 命名空间**：`wrangler.toml` 里 `[[kv_namespaces]]` 只写了 `binding = "CONFIG"`（没写 `id`），wrangler 会在首次部署时自动 provision 一个（名为 `<worker-name>-config`），之后每次部署 `inherited` 复用同一个、数据不丢 —— **不需要手动 `kv namespace create`**；
- 通过 `[[migrations]]` 首次创建 `Stats` Durable Object；
- 注册 cron 触发器 `7 * * * *`（每小时清理超过 1 天的统计桶）；
- 绑定 `CONFIG`（KV）和 `STATS`（DO）。

部署成功后给出一个 `https://<worker-name>.<subdomain>.workers.dev` 地址。

> 想 pin 到一个你自己建的 namespace？先 `npx wrangler kv namespace create CONFIG` 拿到 id，再把 `id` / `preview_id` 填回 `wrangler.toml` 的 `[[kv_namespaces]]`（此时 wrangler 改为引用而非新建）。

### 3. 改完 wrangler.toml 后重生成类型（仅本地开发需要）

```bash
npm run cf-typegen          # 即 npx wrangler types
```

---

## 方式 B — Cloudflare Web 仪表盘（手动）

适用于不方便用 CLI 登录 / 偏好图形界面。需要先用 wrangler **打包成单文件**（仪表盘不会自己编译 TS），再上传到仪表盘、手动建绑定。

### 1. 本地打包（不需要登录）

```bash
npx wrangler deploy --dry-run --outdir=.build
```

产物：`.build/index.js` —— 一个 ~120 KB 的 ES module（含 `export default { fetch, scheduled }` 和 `export { Stats }`），就是可直接上传的 worker 脚本。`wrangler.toml` 里的 KV id 占位符不影响打包。

### 2. 仪表盘创建 Worker

1. Cloudflare Dashboard → **Workers & Pages** → **Create application** → **Create Worker**。
2. 取个名字（如 `simple-apiproxy`）→ **Deploy**。
3. 部署后点 **Edit code**（Quick Edit），把 `.build/index.js` 的**全部内容**粘贴进编辑器（覆盖模板）→ **Deploy**。
   （也可用「上传文件」方式上传 `index.js`。）

### 3. 建 KV 命名空间并绑定

1. Dashboard → **Storage & Databases** → **KV** → **Create a namespace**，命名如 `CONFIG`。
2. 回到该 Worker → **Settings** → **Bindings** → **Add** → **KV namespace**：
   - **Variable name**: `CONFIG`（必须和代码里的绑定名一致）
   - **KV namespace**: 选刚建的。

### 4. 绑定 Durable Object

Worker → **Settings** → **Bindings** → **Add** → **Durable Object**：
- **Variable name**: `STATS`
- **Durable Object class**: 选 `Stats`（仪表盘会从你刚部署的代码里识别出这个导出类）

> 首次绑定即创建该 DO 类（等价于 wrangler 的 `new_sqlite_classes` 迁移）。
> 如果下拉里看不到 `Stats` 类，说明第 2 步的 `index.js` 没粘全 / 没 Deploy；重新部署后再来绑定。

### 5. 配置 Cron 触发器

Worker → **Settings** → **Triggers** → **Cron Triggers** → 添加：

```
7 * * * *
```

（每小时清理 >1 天的统计桶。不要在请求路径上做清理。）

### 6. 设置 compatibility

Worker → **Settings** → **Settings**：
- **Compatibility date**: 设一个近期日期（如 `2026-06-25`）。
- **Compatibility flags** → Add → `nodejs_compat`。

> 仪表盘方式最容易出错的就是漏绑 KV / DO / cron。绑完三件套后，行为与方式 A 完全一致。

---

## 首次配置（两种方式都一样）

部署后 worker 还没配置（KV 里没 config），此时：

1. 浏览器打开 `https://<worker>.workers.dev/` —— **未配置时编辑器就在 `/`**，页面加载默认模板（block 风格 YAML，每行都有注释）。
2. 按需编辑，**至少**填：
   - `admin.password`（编辑器 Basic Auth 口令，首次保存后启用）
   - `upstream.base_url`（真实上游 API）
   - `api_keys:`（至少一个，每项 `name` / `key`）
   - `auth:`（客户端鉴权：`none` / `header` / `password`；不写就是开放代理）
3. **Ctrl-S 保存**（Mac 为 ⌘-S）。保存成功后：
   - 编辑器移到 `management.config_path`（默认模板里是 `/config`），`/` 让给 proxy；
   - 浏览器下次访问会被 Basic Auth 拦下，输入 `admin.username` / `admin.password`。
4. 客户端调用 proxy：

```bash
# auth.type: header（默认）
curl -H "Authorization: Bearer <你的 pre-key>" https://<worker>/<路径>

# auth.type: password
curl -u <username>:<password> https://<worker>/<路径>

# auth.type: none（开放）
curl https://<worker>/<路径>
```

5. 看用量统计：打开 `https://<worker><management.monitor_path>`（默认 `/monitor`），Basic Auth 后是一个自动刷新的统计页。

### 重置为默认

编辑器里**清空全部内容再 Ctrl-S**（空配置 = 重置）。KV 里的 config 被删，回到未配置态，编辑器又出现在 `/`。

---

## 更新 / 重新部署

- **改代码**：
  - 方式 A：`npx wrangler deploy`。
  - 方式 B：重新 `npx wrangler deploy --dry-run --outdir=.build`，把新的 `index.js` 粘进仪表盘 → Deploy。
  - KV 里的配置不受影响，无需重配。
- **只改配置**：直接在 web 编辑器里改并 Ctrl-S，**不需要**重新部署。

---

## 排错

| 现象 | 原因 / 处理 |
|---|---|
| `error code: 1101`（所有请求） | 多半是账户 / 子域问题，或漏了 compatibility。确认 `nodejs_compat` 已开、compatibility_date 合理；换个账户试试。 |
| 编辑器一直 401 | Basic Auth 用户名/口令不对。忘密码就「清空 + 保存」重置（未配置态编辑器开放）。 |
| 保存失败 `[object Object]` | 旧版本问题；新版本的 `.fail` 会显示服务器真实原因（如 `Invalid YAML: ...`）。 |
| monitor 页 / 统计没数据 | proxy 还没被调用过；或 DO 没绑好（仪表盘方式检查 `STATS` 绑定）。 |
| cron 没生效（统计不清理） | 仪表盘方式：确认 Triggers → Cron 里加了 `7 * * * *`。 |
| 仪表盘看不到 `Stats` DO 类 | 第 2 步的 `index.js` 没粘全/没 Deploy；重新部署后再绑。 |

---

## 附：本地开发

```bash
npm run dev          # wrangler dev（本地 miniflare，含 KV + DO + cron 模拟）
npm test             # vitest（workerd 运行时，63 个测试）
npm run typecheck    # tsc --noEmit
```
