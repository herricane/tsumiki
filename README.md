<p align="center"><img src="docs/images/logo.svg" alt="Tsumiki" width="72" height="72"></p>

<h1 align="center">積み木 Tsumiki</h1>

<p align="center"><strong>一课一块，把日语搭起来。</strong><br>
面向中文母语者的互动式日语学习网页：66 课 969 题，从五十音到 N5，听说读写全覆盖。<br>
没有广告、没有能量限制，只有学习、答题、升级的正反馈。</p>

<p align="center"><a href="https://tsumiki.top"><strong>tsumiki.top</strong></a> · <a href="https://tsumiki.xu6648.workers.dev">备用地址</a> · <a href="docs/FORKING.md">二开指南</a></p>

<p align="center">
  <img src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" alt="License: MIT">
  <img src="https://img.shields.io/badge/React-19-61dafb?style=flat-square" alt="React 19">
  <img src="https://img.shields.io/badge/TypeScript-3178c6?style=flat-square" alt="TypeScript">
  <img src="https://img.shields.io/badge/Cloudflare-Workers%20%2B%20D1-f38020?style=flat-square" alt="Cloudflare Workers + D1">
</p>

<p align="center">
  <img src="docs/images/home-desktop.svg?v=4" alt="Tsumiki 首页（桌面端）" width="70%">&nbsp;&nbsp;&nbsp;&nbsp;<img src="docs/images/home-mobile.svg?v=3" alt="Tsumiki 登录后课程总览（手机端，演示进度）" width="23.6%">
</p>

<p align="center"><sub>桌面端首页 · 手机端课程总览（演示进度）——免费注册，手机和电脑打开是同一份进度</sub></p>

## 为什么做这个

想要闯关打怪式的学习节奏和及时正反馈，但不要广告、不要能量限制、不要花哨的动画吉祥物——只有学习、答题、升级。游戏感只激励、不惩罚：答错不扣分，没有断签惩罚。

同时为中文母语者标坑：音调高低线、形近易混词警示（如「安い」是便宜不是安全）、音读训读标注，读错之前先提醒。

## 课程与功能

- **课程**：11 个单元 66 课 969 题——五十音 9 课 + 十个主题单元共 57 课（问候与判断句 → 数字、日期与总复习），按 OpenJLPT N5 词表，674 词全覆盖。每课含讲解、场景对话、新词（音调与类型标注）、语法例句、写字清单；可跳课、可跳到任意一课。
- **题型**：选义、听音选义、听写（应用内假名键盘，不依赖系统日语输入法）、拼句、填空、跟读、描红笔顺、最小对立听辨、假名速练、动词变形。题目与选项每轮随机化，同课核心新词以不同题型重复出现 2–3 次。
- **朗读与跟读**：全部可朗读文本预生成音频；跟读在支持语音识别的浏览器自动判读，不支持的环境降级为录音回放自评。
- **间隔复习**：每个假名、单词、语法点按 1→3→7→14→30→60 天阶梯调度；每日复习、课程内穿插旧知识、单元小测、错题本。
- **游戏感**：经验与等级、连续天数、每日目标、连对火焰、16 个九段位成就（青铜→英杰）。重刷已完成课程不计经验，防刷。
- **账号**：任意邮箱注册登录（可选 Google / GitHub 登录），忘记密码可用邮箱找回（重置链接 30 分钟单次有效），每人进度独立、服务端同步；登录/注册带限流与失败冷却防刷，设置页可改密码、退出所有设备、导出自己的数据或删除账号。
- **双端排版**：手机单栏、桌面编辑式双栏，深色模式跟随系统。

## 快速开始

本地运行（需要 Node.js 20+）：

```bash
# 后端（本地 D1）
cd worker && npm install
cp .dev.vars.example .dev.vars   # 填一个随机 AUTH_SECRET
npm run db:schema:local
npm run dev                      # http://localhost:8787

# 前端（另一个终端）
cd web && npm install
node ../scripts/decode-audio.mjs  # 还原预生成音频
npm run dev                      # http://localhost:5173
```

部署到 Cloudflare、OAuth 配置、一次性登录链接、进度迁移、安全设计与 API 一览见 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)。

## 技术栈

React 19 + TypeScript + Tailwind CSS v4（前端）· Cloudflare Worker + D1（后端与数据库，免费档可运行）· 课程数据为静态 JSON，构建时打包。

## 数据来源与许可

代码为 MIT（见 [LICENSE](LICENSE)）。课程数据不在 MIT 范围内，来自以下 CC BY-SA 来源，转载需保留署名与相同方式共享，详见 [content/ATTRIBUTION.md](content/ATTRIBUTION.md)：

- **OpenJLPT**（CC BY-SA 4.0）— 词汇与语法分级；底层数据 JMdict/KANJIDIC2（EDRDG）、Tatoeba、Jonathan Waller JLPT lists。
- **KanjiVG**（CC BY-SA 3.0）— 笔顺数据。
- **Kanjium**（CC BY-SA 4.0）— 音调数据。

中文释义、讲解与例句为本项目编写（AI 生成并经校验）；朗读音频为本项目预生成。

## 隐私、协议与反馈

- [隐私政策](https://tsumiki.top/privacy) · [用户协议](https://tsumiki.top/terms)：无广告、无第三方统计；数据导出与账号删除在设置页自助完成。
- 问题与建议请走 [GitHub Issues](https://github.com/herricane/tsumiki/issues)，请勿在公开 Issue 中发布邮箱、密码等个人信息。

## 基于本项目做其他语言

引擎与语言内容解耦：改 `site.config.json`、填语言包即可 fork 出其他语言的学习站。见 [docs/FORKING.md](docs/FORKING.md) 与 [docs/LANGUAGE-PACK.md](docs/LANGUAGE-PACK.md)。
