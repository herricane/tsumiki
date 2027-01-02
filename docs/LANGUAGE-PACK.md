# 语言包格式（Language Pack）

一个部署一门语言。语言包是构建期静态数据，目录约定：

```
content/<lang>/
  course.json        # 唯一手写源（web/src/content.json 由构建生成，禁止双写）
  achievements.json  # 成就名/读音/段位名（ID 必须与 shared/achievements.json 一致）
  ATTRIBUTION.md     # 数据来源与署名
site.config.json     # 品牌、目标语言、域名、features 开关（单一配置源）
```

## course.json

- `meta`：`language`（如 `ja`/`fr`）、`schemaVersion: 1`、`title`、`version`、`source_attribution`。
- `units[]`：`id`、`title`、`lessons[]`。
- `lessons[]`：`id`、`title`、`type`（`lesson` 或语言专属如 `kana`）、`intro`、`can_do`、`dialogue[]`、`new_words[]`、`grammar`、`exercises[]`、`writing[]`。
- `new_words[]`：`word`、`reading`、`romaji`（转写，可选）、`meaning_zh`；可选扩展：`pitch_pattern`/`pitch_accent`/`pitch_type`（音调，features.pitchAccent）、`warning_zh`（形近易混提醒，features.falseFriendWarnings）、`reading_type`。
- `exercises[]`：`id`、`type`、题面字段、`options`、`answer`、`audio_text`（听力/跟读）。

> ⚠️ **ID 是进度主键**：unit/lesson/知识点 ID 一经发布不可改名、不可复用、不可换义，改 ID 等于清掉用户对应进度。

## 题型

通用（换语言直接可用）：`choice_zh`、`choice_ja`（中↔目标语选择）、`listen_choice`、`fill_blank`、`build_sentence`、`speak`。
语言专属（features 开关控制）：`kana_read`/`kana_write`（features.kana）、`writing` 笔顺描红（features.strokeWriting，需 strokes 数据）、`listen_type` 假名键盘听写（features.kanaKeyboard）。

被关掉或未知的题型会被校验脚本阻断构建，不会运行时静默出空题；每课在最终开关下必须仍有可出题项。

## 校验

```bash
node scripts/validate-course.mjs                          # 默认日语包
node scripts/validate-course.mjs content/fr/course.json site.config.fr.example.json
```

最小示例包见 `content/fr/course.json`（1 单元 2 课，只用通用题型）。
