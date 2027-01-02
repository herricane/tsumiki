// Top-bar action icons （设置 / 退出 / 首页）: Lucide standard icons
// (house / settings / log-out), one size and stroke for all.
import { Flame, House, LogOut, Notebook, Settings } from "lucide-react";

const PROPS = { size: 20, strokeWidth: 1.8, "aria-hidden": true } as const;

export function SettingsIcon() {
  return <Settings {...PROPS} />;
}

export function LogoutIcon() {
  return <LogOut {...PROPS} />;
}

export function HomeIcon() {
  return <House {...PROPS} />;
}

// The whole top bar （连续天数 / 错题本 / 成就墙 / 设置 / 退出 / 首页）
// shares PROPS: one optical size (20px in a 20px box) and one Lucide
// stroke, so every line icon and the 20px rank seal read as one set.

export function StreakFlameIcon({ lit }: { lit: boolean }) {
  return (
    <Flame
      {...PROPS}
      color={lit ? "var(--seal)" : "var(--dim)"}
      fill={lit ? "var(--vermilion-soft)" : "none"}
    />
  );
}

export function NotebookIcon() {
  return <Notebook {...PROPS} />;
}
