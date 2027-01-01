// Top-bar action icons （设置 / 退出 / 首页）: one linear style for all —
// 15px, 1.8 stroke, round caps/joins, currentColor so each button's
// text color drives its icon.
function Icon({ children }: { children: React.ReactNode }) {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {children}
    </svg>
  );
}

export function SettingsIcon() {
  return (
    <Icon>
      <path d="M3 6h18M3 12h18M3 18h18" />
      <circle cx="9" cy="6" r="2.4" fill="var(--bg)" />
      <circle cx="15" cy="12" r="2.4" fill="var(--bg)" />
      <circle cx="8" cy="18" r="2.4" fill="var(--bg)" />
    </Icon>
  );
}

export function LogoutIcon() {
  return (
    <Icon>
      <path d="M10 4H5v16h5" />
      <path d="M9 12h11" />
      <path d="M16 8l4 4-4 4" />
    </Icon>
  );
}

export function HomeIcon() {
  return (
    <Icon>
      <path d="M4 11.5 12 4l8 7.5" />
      <path d="M6.5 9.5V20h11V9.5" />
      <path d="M10 20v-5h4v5" />
    </Icon>
  );
}
