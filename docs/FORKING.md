# 基于本项目做其他语言（Forking）

引擎（闯关路径、题型轮换、间隔复习、成就、账号、结算）与语言内容解耦。
fork 后主要改配置和内容，不改引擎。

## 清单

1. **改品牌配置**：编辑 `site.config.json`（站名、目标语言、生产域名、Issues 地址、features）。
   参考 `site.config.fr.example.json`。生产域名必须显式填自己的，重置邮件链接只用它。
   同步 `wrangler.toml` 与 `worker/wrangler.toml` 的 `APP_NAME`/`APP_SHORT_NAME`/`APP_ORIGIN`，
   跑 `node scripts/check-site-config.mjs` 核对。
2. **填语言包**：按 `docs/LANGUAGE-PACK.md` 写 `content/<lang>/course.json`（可从 `content/fr/` 示例改起），
   成就文案 `content/<lang>/achievements.json`，署名 `ATTRIBUTION.md`。
   日语专属题型在 features 里关掉；法语等语言的特色题型（阴阳性、变位）需自加。
3. **生成音频**：预生成 sprite + `web/src/audio-manifest.json`，base64 分片入仓、
   `scripts/decode-audio.mjs` 构建时还原。合成管线见 `scripts/generate-audio.py`（日语调校，
   换语言需换 TTS 音色并逐条核查发音；法语注意连读与鼻化元音）。
4. **建自己的基础设施**：Cloudflare 账号、D1 数据库（改 wrangler 的 database_name/id）、
   Worker secrets（`AUTH_SECRET` 必填；OAuth/Resend/Turnstile 可选，见 `docs/DEPLOYMENT.md`）、
   自己的域名绑定。**不要**沿用原站的 D1、域名与密钥。
5. **法律文案**：隐私/条款在 `web/src/legal.tsx`，必须换成你自己的运营主体与联系方式，
   不要保留原站品牌与文案。
6. **部署**：`npm run build`（含语言包校验与同步）→ Cloudflare Workers Builds 绑自己的仓库；
   非生产分支只走 preview 预览，preview 必须绑独立 D1、不注入生产 secrets。
7. **许可证**：代码 MIT；原课程数据 CC BY-SA 4.0（署名随数据走）。你换掉数据后，
   为自己的数据标明来源与许可证。

## 验证

```bash
node scripts/validate-course.mjs content/<lang>/course.json site.config.json
npm run build
```
