// Validate a language pack course.json against site.config features.
// Usage: node scripts/validate-course.mjs [course.json] [config.json]
import { readFileSync, existsSync } from "node:fs";
const configPath = process.argv[3] ?? "site.config.json";
const config = JSON.parse(readFileSync(configPath, "utf8"));
const coursePath = process.argv[2] ?? `content/${config.targetLanguage}/course.json`;
const course = JSON.parse(readFileSync(coursePath, "utf8"));
const errors = [];
const GATED = { kana_read:"kana", kana_write:"kana", writing:"strokeWriting", listen_type:"kanaKeyboard" };
const KNOWN = new Set(["choice_zh","choice_ja","choice_target","listen_choice","fill_blank","build_sentence","speak",...Object.keys(GATED)]);
if (!course.meta?.language) errors.push("meta.language missing");
if (course.meta?.schemaVersion !== 1) errors.push("meta.schemaVersion must be 1");
const ids = new Set(); let lessons = 0, exercises = 0;
for (const unit of course.units ?? []) {
  if (!unit.id || ids.has(unit.id)) errors.push(`bad/duplicate unit id ${unit.id}`);
  ids.add(unit.id);
  for (const lesson of unit.lessons ?? []) {
    lessons++;
    if (!lesson.id || ids.has(lesson.id)) errors.push(`bad/duplicate lesson id ${lesson.id}`);
    ids.add(lesson.id);
    let usable = 0;
    for (const ex of lesson.exercises ?? []) {
      exercises++;
      if (!KNOWN.has(ex.type)) { errors.push(`${lesson.id}: unknown exercise type ${ex.type}`); continue; }
      const gate = GATED[ex.type];
      if (gate && !config.features?.[gate]) { errors.push(`${lesson.id}: type ${ex.type} disabled by features.${gate}`); continue; }
      usable++;
      const opts = ex.options ?? ex.choices;
      if (Array.isArray(opts) && new Set(opts).size !== opts.length) errors.push(`${lesson.id}/${ex.id}: duplicate options`);
    }
    if (usable === 0) errors.push(`${lesson.id}: no usable exercises under current features`);
    if ((lesson.writing?.length ?? 0) > 0 && config.features?.strokeWriting && !existsSync("web/src/strokes.json"))
      errors.push(`${lesson.id}: writing exercises but strokes.json missing`);
  }
}
// Achievement pack ids must match shared thresholds.
try {
  const pack = JSON.parse(readFileSync(`content/${course.meta.language}/achievements.json`, "utf8"));
  const shared = JSON.parse(readFileSync("shared/achievements.json", "utf8"));
  const a = new Set(pack.achievements.map((x) => x.id));
  const b = new Set(Object.keys(shared.thresholds));
  if (a.size !== b.size || [...a].some((x) => !b.has(x))) errors.push("achievement ids != shared thresholds ids");
} catch { /* pack without achievements file: allowed for minimal packs */ }
if (errors.length) { console.error(errors.slice(0, 30).join("\n")); process.exit(1); }
console.log(`OK ${coursePath}: ${course.units.length} units, ${lessons} lessons, ${exercises} exercises`);
