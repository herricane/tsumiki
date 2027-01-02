import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App } from "./App";

// Entry of the lazy signed-in chunk (see app-lazy.tsx). Keeping the
// QueryClientProvider here keeps react-query out of the landing
// page's first download.
const queryClient = new QueryClient();

export default function AppEntry() {
  return (
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  );
}
