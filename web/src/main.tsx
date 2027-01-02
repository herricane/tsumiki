import { StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { LazyApp, preloadApp } from "./app-lazy";
import { AuthGate } from "./auth";
import { LegalPage } from "./legal";
import { rememberedEmail } from "./snapshot";
import "./theme.css";
import { initTheme } from "./theme";

initTheme();

// A remembered session renders the app immediately; start its chunk
// download in parallel with the session check instead of after it.
if (rememberedEmail()) preloadApp();

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("missing #root element");
}

createRoot(rootEl).render(
  <StrictMode>
      {window.location.pathname === "/privacy" ? (
        <LegalPage kind="privacy" />
      ) : window.location.pathname === "/terms" ? (
        <LegalPage kind="terms" />
      ) : (
        <AuthGate>
          <Suspense
            fallback={
              <div className="min-h-dvh bg-[var(--bg)] text-[var(--text)]">
                <p className="px-4 py-20 text-center text-[var(--dim)]">
                  正在加载…
                </p>
              </div>
            }
          >
            <LazyApp />
          </Suspense>
        </AuthGate>
      )}
  </StrictMode>,
);
