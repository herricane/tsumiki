# 部署与开发文档

本文承接 README 移出的细节：目录结构、本地运行、Cloudflare 部署、登录与安全设计、API 一览与部署包说明。产品介绍见 [README](../README.md)。基于本项目二次开发其他语言见 [FORKING.md](FORKING.md)（独立文档）。

## 目录结构

```
.
├── content/            # 课程源数据 + 署名说明
│   ├── phase1.json
│   ├── strokes.json
│   └── ATTRIBUTION.md
├── web/                # 前端（构建产物 web/dist）
│   └── src/            # React 应用；storage.ts 是唯一的进度存储接口
└── worker/             # Cloudflare Worker API
    ├── src/            # index.ts 路由 / auth.ts 登录 / logic.ts 进度逻辑
    ├── schema.sql      # D1 建表
    ├── wrangler.toml   # 部署配置（占位符，无密钥）
    └── scripts/        # 登录链接生成、种子进度导入
```

## 本地运行

需要 Node.js 20+。两个终端：

```bash
# 终端 1：后端（本地 D1）
cd worker
npm install
cp .dev.vars.example .dev.vars   # 填一个随机 AUTH_SECRET
npm run db:schema:local
npm run dev                      # http://localhost:8787

# 终端 2：前端（Vite 把 /api 代理到 8787）
cd web
npm install
node ../scripts/decode-audio.mjs   # 还原预生成音频（仓库中以 base64 文本存放）
npm run dev                      # http://localhost:5173
```

本地登录：没配邮件服务时用一次性登录链接——

```bash
cd worker
AUTH_SECRET=<与 .dev.vars 相同> node scripts/create-login-link.mjs \
  --email you@example.com --base-url http://localhost:5173
npx wrangler d1 execute tsumiki --local --file=login-link.sql
# 打开脚本打印的链接，点「用此链接登录」
```

也可以只跑后端看完整成品：`cd web && npm run build` 后 `cd ../worker && npm run dev`，打开 http://localhost:8787 。

## 部署到 Cloudflare

1. **建数据库并填 ID**

   ```bash
   cd worker && npm install
   npx wrangler login
   npx wrangler d1 create tsumiki
   ```

   把输出的 `database_id` 填进根目录与 `worker/` 的 `wrangler.toml`。

2. **建表**

   ```bash
   npm run db:schema:remote
   ```

3. **设置密钥**（不进仓库）

   ```bash
   npx wrangler secret put AUTH_SECRET   # 长随机串，如 openssl rand -hex 32
   ```

   邮箱+密码注册登录开箱即用（任意邮箱可注册，无白名单）。可选配置第三方登录（不配则登录页不显示对应按钮）：

   - **Google**：[Google Cloud Console](https://console.cloud.google.com/apis/credentials) 创建 OAuth 2.0 Web 客户端，授权重定向 URI 填 `https://<你的域名>/api/auth/oauth/google/callback`，然后：
     ```bash
     npx wrangler secret put GOOGLE_CLIENT_ID
     npx wrangler secret put GOOGLE_CLIENT_SECRET
     ```
   - **GitHub**：GitHub Settings → Developer settings → OAuth Apps → New OAuth App，Authorization callback URL 填 `https://<你的域名>/api/auth/oauth/github/callback`，然后：
     ```bash
     npx wrangler secret put GITHUB_CLIENT_ID
     npx wrangler secret put GITHUB_CLIENT_SECRET
     ```
   - **找回密码邮件（Resend，可选）**：在 [Resend](https://resend.com) 添加并验证你的发信域名（DKIM/SPF/DMARC 记录写进 DNS），创建 Sending access 的 API Key 后：
     ```bash
     npx wrangler secret put RESEND_API_KEY
     ```
     发件人默认为 `積み木 Tsumiki <no-reply@tsumiki.top>`，自托管请在 `wrangler.toml` 的 `[vars]` 设置 `RESET_FROM`（你已验证的域名地址）与 `APP_ORIGIN`（你的站点 origin，重置链接用）。不配 `RESEND_API_KEY` 时忘记密码接口仍返回中性成功、只是不发信。

5. **构建并部署**

   ```bash
   cd ../web && npm install && node ../scripts/decode-audio.mjs && npm run build
   cd ../worker && npx wrangler deploy
   ```

   部署后地址形如 `https://tsumiki.<你的子域名>.workers.dev`，也可绑定自有域名（Cloudflare 控制台 Workers → tsumiki → Settings → Domains & Routes）。

### 没有邮件服务时：一次性登录链接

部署者可随时生成一条单次有效的登录链接（token 只以 HMAC 哈希存 D1）：

```bash
cd worker
AUTH_SECRET=<与 Worker secret 相同> node scripts/create-login-link.mjs \
  --email you@example.com \
  --base-url https://tsumiki.<你的子域名>.workers.dev \
  --hours 24
npx wrangler d1 execute tsumiki --remote --file=login-link.sql
```

打开脚本打印的链接，点「用此链接登录」即可（页面确认一步，避免邮件扫描器预取烧掉链接）。用过即失效，过期作废。`login-link.sql` 已被 `.gitignore` 忽略。

### 迁移已有进度（可选）

若有从旧版本导出的 `seed-progress.json`（含经验、课程状态、知识点调度、成就、设置等全部进度），可导入到某个账号：

```bash
cd worker
node scripts/import-seed.mjs --seed ../seed-progress.json --email you@example.com
npx wrangler d1 execute tsumiki --remote --file=seed.sql
```

导入会覆盖该账号现有进度，请在首次学习前执行。`seed-progress.json` 是个人数据，已被 `.gitignore` 忽略，不要提交到公开仓库。

## 登录与安全设计

- 任意邮箱可注册；密码以 PBKDF2-HMAC-SHA256（10 万次迭代、每用户独立盐）哈希存储，不存明文。注册只创建新账号，绝不认领已有账号（无密码的种子/OAuth 账号须先用原方式登录，再在设置页设密码）。
- Google / GitHub OAuth 授权码流程，state cookie 防 CSRF；仅接受已验证邮箱（GitHub 无条件取 `/user/emails` 的 verified 地址）。首次第三方登录不按邮箱自动合并已有账号；已有账号须先登录，再在设置页显式绑定（`?bind=1`）。
- 会话 cookie `HttpOnly; Secure; SameSite=Lax`，30 天；服务端只存 token 的 HMAC 哈希，退出登录即删行撤销。
- 一次性登录链接同理只存哈希，单次使用。旧邮箱验证码登录已停用，`/api/auth/request-otp` 与 `/api/auth/verify-otp` 返回 410。
- **找回密码**：`POST /api/auth/forgot-password` 恒定返回中性成功（账号不存在、超限流、未配邮件服务都一样），查号/签发/发信在 `waitUntil` 后台完成，响应时序不泄露账号是否存在；限流为每邮箱 3 次/小时、每 IP 10 次/小时（超限请求不记账、窗口自动排空），另有约 80 封/24 小时的全局发信预算保护 Resend 免费额度。重置 token 32 随机字节、只存 HMAC 哈希、30 分钟单次有效，新申请作废旧链接；`POST /api/auth/reset-password` 先校验弱口令再以单事务条件写完成改密+吊销全部会话+核销 token，重放已用 token 无任何副作用。无密码的 OAuth 账号也可经注册邮箱找回设密码（邮箱已经 provider 验证）。
- 未登录只显示登录页；全部进度接口要求会话，且每个查询按 `user_id` 隔离。
- 修改类请求校验 `Origin` 同源与 `Sec-Fetch-Site`（CSRF 防护）。
- **防刷（免费档双墙）**：Workers Rate Limiting binding 粗限流——登录 60 次/分钟/IP、注册 10 次/分钟/IP、登录链接 10 次/分钟/IP（按机房近似计数，key 为标识符的 HMAC 哈希）；D1 第二道墙——登录失败按 (邮箱, IP) 对渐进冷却（15 分钟窗口内失败 5 次冷却 1 分钟、8 次 5 分钟、12 次 15 分钟，成功清零）、单邮箱失败 40 次/小时且来自 ≥5 个不同 IP 才触发上限（防单 IP 锁死真用户）、成功注册 20 次/小时/IP。故意不设「按邮箱计全部尝试」的限流，避免他人拿你的邮箱刷请求把你锁在门外；已注册邮箱的注册冲突返回 409 且不消耗配额。尝试记录只存邮箱/IP 的密钥哈希，保留 7 天（每日 Cron Trigger 清理）。不存在的账号登录同样跑 PBKDF2 等时校验，错误信息统一。常见弱口令（top 列表与邮箱前缀）注册/改密时拒绝。429 响应带 `Retry-After`。
- **Turnstile 人机验证（可选，默认关）**：在 Cloudflare 控制台 Turnstile 新建 widget（主机名填站点域名），把公开 site key 写进 `wrangler.toml` 的 `[vars] TURNSTILE_SITE_KEY`，secret 用 `npx wrangler secret put TURNSTILE_SECRET_KEY` 设置；两者都配才启用，登录/注册页出现验证框，后端校验通过才放行。验证服务不可达时返回 503 临时拒绝（fail-closed）。本地可用官方测试密钥（site key `1x00000000000000000000AA`）验证路径。
- **安全响应头**：页面带 CSP（`default-src 'self'`，仅为 Turnstile 预留 `challenges.cloudflare.com`，录音回放放行 `blob:` 媒体）、`X-Content-Type-Options`、`Referrer-Policy`、`X-Frame-Options: DENY` + `frame-ancestors 'none'`、`Permissions-Policy`（麦克风仅本站，摄像头/定位/支付关）、主机级 HSTS（无 includeSubDomains、无 preload）。API 响应带同套头（无 CSP）。
- 设置页可改密码（须当前密码，新密码至少 8 位且不同；改后吊销全部旧会话并轮换当前会话 cookie）、为第三方登录账号设密码（须 30 分钟内新鲜登录）、退出所有设备。单账号最多保留 10 个会话。
- 注册须勾选同意《用户协议》与《隐私政策》（站内 /terms、/privacy，未登录可直达）。
- 设置页可自助导出数据（JSON，不含秘密）与删除账号（确认词 + 密码校验，删除全部 user_id 表行并清会话 cookie）。

## API 一览

全部同源 `/api/*`，JSON。除健康检查与登录外均需会话 cookie。

| 方法与路径 | 说明 |
|---|---|
| `GET /api/health` | 健康检查 |
| `POST /api/auth/register` | 邮箱注册 `{email, password, turnstileToken?}`（限流） |
| `POST /api/auth/login` | 邮箱密码登录 `{email, password, turnstileToken?}`（限流+失败冷却） |
| `POST /api/auth/forgot-password` | 申请找回密码 `{email}`（恒定中性成功，限流；重置链接经 Resend 发送） |
| `POST /api/auth/reset-password` | 用邮件链接重置密码 `{token, newPassword}`（单次、30 分钟，成功吊销全部会话） |
| `GET /api/auth/oauth/google` / `github` | 第三方登录跳转（`.../callback` 回调；`?bind=1` 为登录后显式绑定） |
| `POST /api/auth/login-link` | 一次性链接登录 `{token}` |
| `POST /api/auth/logout` | 退出登录 |
| `POST /api/auth/logout-all` | 退出所有设备（吊销全部会话） |
| `GET /api/auth/me` | 当前用户（含是否已设密码、第三方绑定） |
| `POST /api/account/password` | 改/设密码 `{currentPassword?, newPassword}`，成功轮换会话 cookie |
| `POST /api/state` | 全部进度：经验/等级/连续天数/课程状态/错题数/设置/成就/复习调度 |
| `POST /api/lessons/complete` | 结算一课（经验构成、庆祝事件） |
| `POST /api/lessons/skip` / `skip-to` | 跳过一课 / 跳到某一课 |
| `GET /api/mistakes?limit=10` | 错题本（最近答错优先） |
| `POST /api/review/finish` | 结算错题复习 |
| `POST /api/srs/finish` | 结算每日复习 / 单元小测 |
| `POST /api/writing/record` | 记录一次写字练习 |
| `POST /api/settings` | 保存设置（每日目标/音效/罗马音/穿插复习） |
| `POST /api/progress/reset` | 重置进度（保留设置） |
| `POST /api/account/export` | 导出本人全部数据（JSON，不含密码/令牌哈希） |
| `POST /api/account/delete` | 删除账号与全部数据（须确认词；有密码账号须验密码） |
| `POST /api/reports/question` | 题目反馈（登录后）：`{category, note?, exerciseKey, lessonId, exerciseType, prompt?, expectedAnswer?, audioText?, mode?}`，category 为 wrong_answer/wrong_audio/unclear/other；每用户 10 次/小时、30 次/天，同题同类 24 小时内去重 |

题目反馈存 D1 `question_reports` 表（status: open/resolved/ignored）。维护者查看未处理反馈：

```bash
npx wrangler d1 execute tsumiki --remote --command "SELECT id, datetime(created_at/1000,'unixepoch','+8 hours') AS time, category, lesson_id, exercise_type, prompt, expected_answer, audio_text, note FROM question_reports WHERE status='open' ORDER BY created_at DESC LIMIT 50"
# 处理完标记：UPDATE question_reports SET status='resolved' WHERE id IN (...)
```

## 数据来源与许可

代码为 MIT（见 `LICENSE`）。课程数据不在 MIT 范围内，来自以下 CC BY-SA 来源，转载需保留署名与相同方式共享，详见 `content/ATTRIBUTION.md`：

- **OpenJLPT**（CC BY-SA 4.0）— 词汇与语法分级；底层数据 JMdict/KANJIDIC2（EDRDG）、Tatoeba、Jonathan Waller JLPT lists。
- **KanjiVG**（CC BY-SA 3.0，https://github.com/KanjiVG/kanjivg）— 笔顺数据。
- **Kanjium**（CC BY-SA 4.0，https://github.com/mifunetoshiro/kanjium）— 音调数据；pitch accent notation provided by Uros O. through his free database (Kanjium)。

中文释义、讲解与例句为本项目编写（AI 生成并经校验）；朗读音频为本项目预生成。

## 部署包（deploy-bundle/）

`deploy-bundle/` 是预构建的部署包：打包好的 Worker（`worker.js`）、静态资产清单（`manifest.json`，含每个资产的哈希/大小/内容类型）与资产的 base64 文本。它让无法直接上传二进制的环境也能通过拉取仓库完成部署；正常用 wrangler 部署时不需要它。音频精灵同理以 `web/src/assets/ja-audio.mp3.b64.parts/` 文本形式存放，克隆后运行 `node scripts/decode-audio.mjs` 还原。

### 用 Workers Builds 从 GitHub 自动部署（推荐）

在 Cloudflare 控制台 Workers & Pages → tsumiki → Settings → Build 里连接本仓库，构建命令 `npm run build`、部署命令 `npm run deploy`。之后每次推送到 `main` 自动上线。`AUTH_SECRET` 用 `wrangler secret put AUTH_SECRET` 设置一次即可，后续部署会保留。

## 备份与监控（运维）

- **备份**：每日由运维侧定时任务把 D1 全表导出到私有目录（不在本仓库），生成 SQLite + SQL 两种格式并做完整性与行数校验，保留最近 14 份。恢复：新建 D1 后 `npx wrangler d1 execute <db> --remote --file=<backup>.sql`。备份含密码/会话哈希，切勿公开。
- **监控**：定时健康检查（`/api/health` + 首页），异常才告警；每日备份时顺带记录 Workers 请求量与 D1 读写行数（GraphQL Analytics），对照免费额度（Workers 10 万请求/天、D1 500 万行读/10 万行写/天）观察，接近上限时告警。
