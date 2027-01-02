// Privacy policy (/privacy) and terms of use (/terms).
// Rendered before the auth gate so both pages open directly whether
// or not the visitor is signed in. Content mirrors the actual data
// practices in worker/src/auth.ts, worker/schema.sql,
// web/src/snapshot.ts and web/src/speech-input.ts — update this file
// whenever those change.

import { useEffect } from "react";
import { HomeIcon } from "./icons";
import { SITE } from "./site-config";

const ISSUES_URL = SITE.issuesUrl;
const ISSUES_LABEL = "GitHub Issues";
const UPDATED = "2027 年 1 月 2 日";

interface Section {
  title: string;
  body: string[];
}

const PRIVACY: Section[] = [
  {
    title: "我们收集什么",
    body: [
      "账号信息：注册时填写的邮箱地址。密码不以明文保存，服务端只存经 PBKDF2-HMAC-SHA256（10 万次迭代、每用户独立盐）哈希后的结果，无法从中还原你的密码。",
      "第三方登录（可选）：如果你选择用 Google 或 GitHub 登录，我们只保存该服务返回的已验证邮箱和第三方账号标识，用于关联你的账号；不保存你的第三方密码。",
      "题目反馈（可选）：当你在答题后通过「题目有问题？」提交反馈时，我们保存你选择的问题类型、补充留言，以及该题的课次、题型、题面与期望答案等上下文，用于定位并修复题目错误；反馈与你的账号关联，删除账号时一并删除，导出数据时包含在内。请勿在留言中填写与题目无关的个人信息。",
      "学习数据：课程完成与跳过状态、经验与等级、连续学习天数、每日目标、错题记录、复习排期（每个知识点的掌握阶段与下次复习日期）、成就、单元小测成绩、设置项，以及学习日期与时段类计数（如早起、夜更かし成就的统计）。",
      "会话信息：登录后浏览器保存一个 30 天有效的 HttpOnly 会话 cookie，服务端只保存其哈希值；退出登录即失效。使用第三方登录时还会短暂设置一个 10 分钟有效的校验 cookie。",
      "安全记录：为防止批量注册、撞库等滥用，登录与注册时会处理你的 IP 地址和尝试记录；服务端只保存邮箱与 IP 的密钥哈希（假名化处理，不保存原文），用于限流与失败冷却，保留 7 天后自动删除。托管服务商 Cloudflare 还会为安全与运维生成必要的访问日志。",
      "找回密码邮件：当你申请找回密码时，我们通过邮件服务商 Resend 向你的注册邮箱发送一封含重置链接的邮件，Resend 会处理收件邮箱与邮件内容以完成投递。重置链接 30 分钟内有效、只能使用一次，服务端只保存其哈希值；重置成功后你在所有设备上的登录都会失效。",
      "人机验证（启用时）：本站可能启用 Cloudflare Turnstile 区分真人与自动化程序，届时你的浏览器会向 Cloudflare 发送必要的验证信号，受 Cloudflare 隐私政策约束；本站只接收验证是否通过的结果。",
      "本机数据：为加快打开速度，你的浏览器 localStorage 中会保存登录邮箱、最近一次进度快照和少量界面偏好（如单元展开状态、跟读方式偏好）。退出登录会清除邮箱与进度快照；其余偏好可通过清除浏览器站点数据删除。",
    ],
  },
  {
    title: "我们如何使用",
    body: [
      "仅用于提供本服务本身：账号登录、跨设备同步进度、安排间隔复习、统计成就，以及保障账号与接口安全、防滥用。",
      "本站没有广告，不接入第三方统计分析，不出售或出租你的个人信息，也不将其用于与学习无关的营销。",
    ],
  },
  {
    title: "跟读与语音",
    body: [
      "跟读题需要麦克风权限，仅在你主动点击开始时请求。",
      "语音识别模式使用浏览器自带的 Web Speech API：你的语音可能被发送到浏览器厂商的识别服务进行转写，该处理受浏览器厂商的隐私政策约束。本站服务器不接收、不保存你的录音或识别文本，只记录跟读通过次数等学习计数。",
      "录音回放自评模式下，录音只保留在本机浏览器内存中供你回放，不上传到本站服务器，离开题目后即释放。",
    ],
  },
  {
    title: "存储地点与跨境",
    body: [
      "本站托管在 Cloudflare Workers 与 D1 上，账号与学习数据在境外服务器处理和存储。如果你位于中国大陆，使用本服务意味着你的上述数据将被传输至境外处理；注册即表示你知悉并同意这一跨境处理。",
      "除托管服务商 Cloudflare（及其为安全与运维生成的必要访问日志）、找回密码邮件的发送服务商 Resend（仅处理收件邮箱与邮件内容）外，我们不向其他第三方提供你的数据；你主动使用 Google/GitHub 登录或浏览器语音识别时，相应服务商会按其政策处理必要信息。",
    ],
  },
  {
    title: "保留与你的权利",
    body: [
      "账号与学习数据保留至你删除账号为止；上述安全记录（邮箱与 IP 的哈希、登录失败计数）保留 7 天后自动删除。导出与删除均可在登录后的设置页自助完成：导出会下载一份 JSON 文件（不含密码哈希、会话令牌等秘密）；删除账号会立即删除邮箱、密码哈希、第三方账号关联、会话与全部学习数据，无法恢复。",
      "账号邮箱暂不支持自助修改。其他问题可通过 GitHub Issues 反馈；请勿在公开 Issue 中发布邮箱、密码等个人信息。",
    ],
  },
  {
    title: "未成年人",
    body: [
      "未满 14 周岁的用户应在监护人同意并指导下使用本服务。如发现未经监护人同意收集了未满 14 周岁儿童的个人信息，我们会及时删除。",
    ],
  },
  {
    title: "安全",
    body: [
      "我们采取的措施包括：全站 HTTPS、密码加盐哈希、会话 cookie 的 HttpOnly 与 SameSite 属性、服务端仅存令牌哈希、登录与注册限流和失败冷却、按账号隔离全部数据查询。你可以在设置页修改密码或退出所有设备，忘记密码时可用注册邮箱找回。任何系统都无法保证绝对安全，请使用与其他网站不同的密码，并保护好你的邮箱账号。",
    ],
  },
  {
    title: "政策变更与联系",
    body: [
      "本政策更新时会修改本页顶部的更新日期；涉及数据用途的重大变更会在站内提示，必要时重新征求你的同意。",
      "对本政策有任何问题，可通过 GitHub Issues 反馈；请勿在公开 Issue 中发布邮箱、密码等个人信息。",
    ],
  },
];

const TERMS: Section[] = [
  {
    title: "服务说明",
    body: [
      `${SITE.siteName} 是面向中文初学者的免费日语学习服务，供个人学习使用。目前不收费，也没有付费功能；如未来引入收费功能，会提前在站内说明，不会追溯收费。`,
    ],
  },
  {
    title: "账号",
    body: [
      "注册时请提供你本人可用的邮箱，并妥善保管密码；忘记密码时可通过登录页的邮箱找回重置。通过你的账号进行的操作视为你本人的操作。发现账号被冒用时请尽快修改密码并退出所有设备，也可通过 GitHub Issues 反馈（请勿在公开 Issue 中发布个人信息）。",
      "未满 14 周岁的用户应在监护人同意并指导下注册和使用。",
    ],
  },
  {
    title: "使用规范",
    body: [
      "不得攻击、干扰或绕过本站的安全与限流措施；不得以自动化方式滥用接口、批量抓取并影响服务正常运行；不得冒用他人身份或账号；不得利用本服务从事违法活动。",
      "违反上述规范时，我们可以限制或终止相关账号的使用。",
    ],
  },
  {
    title: "内容说明",
    body: [
      "课程内容经编写与校验，但可能存在错误或不自然之处；本站不保证学习效果、考试通过或达到特定语言等级。课程中的 N5 词汇范围按 OpenJLPT 词表统计，并非日本语能力测试官方词表。",
      "发现内容错误欢迎在答题后通过「题目有问题？」反馈，或通过 GitHub Issues 反馈。",
    ],
  },
  {
    title: "知识产权",
    body: [
      "本站代码以 MIT 许可开源。课程数据来自 OpenJLPT、KanjiVG、Kanjium 等 CC BY-SA 来源，转载或再分发时须保留署名并以相同方式共享，详见仓库中的署名说明。",
      "第三方名称与商标归其各自权利人所有。",
    ],
  },
  {
    title: "服务变更与责任",
    body: [
      "我们可能调整课程内容与功能，也可能在提前说明后停止服务；停止前会尽量为用户预留导出数据的机会。",
      "在法律允许的范围内，本站按现状提供服务，对因不可抗力、网络或第三方服务中断造成的损失不承担责任；本条不排除或限制依法不得排除的责任。",
    ],
  },
  {
    title: "隐私与变更",
    body: [
      "我们如何处理你的数据见《隐私政策》。本协议更新时会修改本页顶部的更新日期；继续使用本服务即视为接受更新后的协议，重大变更会在站内提示。",
      "有任何问题，可通过 GitHub Issues 反馈；请勿在公开 Issue 中发布邮箱、密码等个人信息。",
    ],
  },
];

export function LegalPage({ kind }: { kind: "privacy" | "terms" }) {
  const isPrivacy = kind === "privacy";
  const title = isPrivacy ? "隐私政策" : "用户协议";
  const sections = isPrivacy ? PRIVACY : TERMS;

  useEffect(() => {
    document.title = `${title} · ${SITE.siteNameShort} ${SITE.brandGlyph}`;
  }, [title]);

  return (
    <div className="min-h-dvh bg-[var(--bg)] text-[var(--text)]">
      <header className="mx-auto flex w-full max-w-3xl items-baseline justify-between px-6 pt-5">
        <a href="/" className="flex items-center gap-2.5 text-lg font-semibold">
          <span aria-hidden className="jp-serif block-hard-sm flex h-9 w-9 items-center justify-center rounded-[4px] bg-[var(--seal)] text-lg font-bold text-white">つ</span>
          <span className="jp-serif">{SITE.brandGlyph}</span> <span className="text-[var(--dim)]">{SITE.siteNameShort}</span>
        </a>
        <a
          href="/"
          className="hvr-link flex min-h-11 items-center gap-1.5 text-base text-[var(--accent)]"
        >
          <HomeIcon /> 首页
        </a>
      </header>
      <main className="view-in mx-auto w-full max-w-3xl px-6 pb-safe">
        <h1 className="zh-serif mt-10 text-[34px] font-semibold leading-snug md:mt-14 md:text-[40px]">
          {title}
        </h1>
        <p className="mt-3 text-base text-[var(--dim)]">更新日期：{UPDATED}</p>
        {sections.map((section) => (
          <section key={section.title} className="mt-10 border-t border-[var(--border)] pt-6">
            <h2 className="zh-serif text-xl font-semibold">{section.title}</h2>
            {section.body.map((paragraph) => (
              <p key={paragraph.slice(0, 24)} className="mt-3 text-base leading-7 text-[var(--dim)]">
                {paragraph.includes(ISSUES_LABEL) ? (
                  <>
                    {paragraph.split(ISSUES_LABEL)[0]}
                    <a
                      href={ISSUES_URL}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[var(--accent)] underline underline-offset-4"
                    >
                      {ISSUES_LABEL}
                    </a>
                    {paragraph.split(ISSUES_LABEL).slice(1).join(ISSUES_LABEL)}
                  </>
                ) : (
                  paragraph
                )}
              </p>
            ))}
          </section>
        ))}
        <footer className="mt-14 flex flex-wrap gap-x-6 gap-y-2 border-t border-[var(--border)] py-8 text-sm text-[var(--dim)]">
          <a href="/privacy" className="hvr-link text-[var(--accent)]">隐私政策</a>
          <a href="/terms" className="hvr-link text-[var(--accent)]">用户协议</a>
          <span>課程数据：OpenJLPT · KanjiVG · Kanjium（CC BY-SA）</span>
        </footer>
      </main>
    </div>
  );
}
