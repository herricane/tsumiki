# Tsumiki · 積み木

面向中文初学者的互动式日语学习网页：像搭积木一样，一课一课把假名、词汇和语法垒起来。

多邻国式的听说读写互动练习，但没有广告、没有能量限制、没有花哨的动画吉祥物——只有学习、答题、升级的正反馈。进度保存在服务端，手机和电脑打开是同一份；每个账号的进度互相独立。

## 功能

- **课程**：11 个单元 66 课 969 题（内容 v1.0.0）——五十音 9 课 + 基础日语①–⑩ 共 57 课，OpenJLPT N5 词汇 674 词全覆盖。每课含讲解、场景对话、新词（带音调高低线与类型标注）、语法例句、写字清单；可跳课、可跳到任意一课。
- **题型**：选义/选日语、听音选义、听写（应用内假名键盘，不依赖系统日语输入法）、拼句、填空、跟读、写字描红（笔顺动画 + 覆盖率判分）、最小对立听辨（长音/促音/拨音/清浊/音调）、假名速练、动词变形（ます/て/ない/た形程序化出题）。题目与选项每轮随机化。
- **朗读**：全部可朗读文本预生成音频（音频精灵，离线可用）；系统语音合成仅作兜底。
- **跟读**：支持 Web Speech API 的浏览器（安卓/桌面 Chrome、Edge、Safari）走语音识别自动判读；不支持的环境（如部分内嵌浏览器）自动降级为录音回放自评，并说明原因。
- **间隔复习**：每个假名/单词/语法点是一个知识点，按 1/3/7/14/30/60 天阶梯调度；每日复习、课程内穿插约三成旧知识、单元小测、错题本。
- **游戏感（只激励、不惩罚）**：经验与等级、连续学习天数、每日目标、连对火焰、16 个九段位成就（青铜→英杰，含 ∞ 刷新）、单元完成庆祝、合成音效（可关）。重刷已完成课程不计经验。
- **设置**：每日目标、音效、罗马音显示节奏、穿插复习开关，全部服务端持久化。
- **双端排版**：手机单栏、平板放宽、桌面编辑式双栏；深色模式跟随系统；尊重 `prefers-reduced-motion`。

## 技术栈

| 部分 | 技术 |
|---|---|
| 前端 `web/` | React 19 + TypeScript + Tailwind CSS v4 + Vite，TanStack Query |
| 后端 `worker/` | Cloudflare Worker（TypeScript + Zod），静态资源与 `/api/*` 同源 |
| 数据库 | Cloudflare D1（SQLite），全部表带 `user_id` 多用户隔离 |
| 登录 | 任意邮箱注册登录（邮箱+密码）+ Google / GitHub OAuth + 一次性管理员登录链接；HttpOnly cookie 会话 |
| 课程数据 `content/` | 静态 JSON（`phase1.json` / `strokes.json`），构建时打包进前端 |

一个 Worker 同时托管前端静态产物和 API，部署在 Cloudflare 免费档即可。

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
  --email xu6648@gmail.com --base-url http://localhost:5173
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
  --email xu6648@gmail.com \
  --base-url https://tsumiki.<你的子域名>.workers.dev \
  --hours 24
npx wrangler d1 execute tsumiki --remote --file=login-link.sql
```

打开脚本打印的链接，点「用此链接登录」即可（页面确认一步，避免邮件扫描器预取烧掉链接）。用过即失效，过期作废。`login-link.sql` 已被 `.gitignore` 忽略。

### 迁移已有进度（可选）

若有从旧版本导出的 `seed-progress.json`（含经验、课程状态、知识点调度、成就、设置等全部进度），可导入到某个账号：

```bash
cd worker
node scripts/import-seed.mjs --seed ../seed-progress.json --email xu6648@gmail.com
npx wrangler d1 execute tsumiki --remote --file=seed.sql
```

导入会覆盖该账号现有进度，请在首次学习前执行。`seed-progress.json` 是个人数据，已被 `.gitignore` 忽略，不要提交到公开仓库。

## 登录与安全设计

- 任意邮箱可注册；密码以 PBKDF2-HMAC-SHA256（10 万次迭代、每用户独立盐）哈希存储，不存明文。已导入种子进度但未设密码的账号，用同邮箱注册即认领关联。
- Google / GitHub OAuth 授权码流程，state cookie 防 CSRF；仅接受已验证邮箱，同邮箱自动关联同一账号。
- 会话 cookie `HttpOnly; Secure; SameSite=Lax`，30 天；服务端只存 token 的 HMAC 哈希，退出登录即删行撤销。
- 一次性登录链接同理只存哈希，单次使用。
- 未登录只显示登录页；全部进度接口要求会话，且每个查询按 `user_id` 隔离。
- 修改类请求校验 `Origin` 同源（CSRF 防护）。

## API 一览

全部同源 `/api/*`，JSON。除健康检查与登录外均需会话 cookie。

| 方法与路径 | 说明 |
|---|---|
| `GET /api/health` | 健康检查 |
| `POST /api/auth/register` | 邮箱注册 `{email, password}` |
| `POST /api/auth/login` | 邮箱密码登录 `{email, password}` |
| `GET /api/auth/oauth/google` / `github` | 第三方登录跳转（`.../callback` 回调） |
| `POST /api/auth/login-link` | 一次性链接登录 `{token}` |
| `POST /api/auth/logout` | 退出登录 |
| `GET /api/auth/me` | 当前用户 |
| `POST /api/state` | 全部进度：经验/等级/连续天数/课程状态/错题数/设置/成就/复习调度 |
| `POST /api/lessons/complete` | 结算一课（经验构成、庆祝事件） |
| `POST /api/lessons/skip` / `skip-to` | 跳过一课 / 跳到某一课 |
| `GET /api/mistakes?limit=10` | 错题本（最近答错优先） |
| `POST /api/review/finish` | 结算错题复习 |
| `POST /api/srs/finish` | 结算每日复习 / 单元小测 |
| `POST /api/writing/record` | 记录一次写字练习 |
| `POST /api/settings` | 保存设置（每日目标/音效/罗马音/穿插复习） |
| `POST /api/progress/reset` | 重置进度（保留设置） |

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
