// Top-bar action icons （设置 / 退出 / 首页）: Lucide standard icons
// (house / settings / log-out), one size and stroke for all.
import { House, LogOut, Notebook, Settings } from "lucide-react";

const PROPS = { size: 15, strokeWidth: 1.8, "aria-hidden": true } as const;

export function SettingsIcon() {
  return <Settings {...PROPS} />;
}

export function LogoutIcon() {
  return <LogOut {...PROPS} />;
}

export function HomeIcon() {
  return <House {...PROPS} />;
}

export function NotebookIcon() {
  return <Notebook {...PROPS} />;
}
