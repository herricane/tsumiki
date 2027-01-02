import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { AuthGate } from "./auth";
import { LegalPage } from "./legal";
import "./theme.css";
import { initTheme } from "./theme";

initTheme();

const queryClient = new QueryClient();

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("missing #root element");
}

createRoot(rootEl).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      {window.location.pathname === "/privacy" ? (
        <LegalPage kind="privacy" />
      ) : window.location.pathname === "/terms" ? (
        <LegalPage kind="terms" />
      ) : (
        <AuthGate>
          <App />
        </AuthGate>
      )}
    </QueryClientProvider>
  </StrictMode>,
);
