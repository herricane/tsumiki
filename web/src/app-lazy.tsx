import { lazy } from "react";

// The signed-in app (course data ~140KB gz, session UI, audio
// manifest, react-query) is a separate chunk: signed-out visitors on
// the landing / login / legal pages never download it. preloadApp()
// warms the chunk when sign-in looks likely (remembered session,
// login page idle) so entering the app does not wait on it then.
const loadApp = () =>
  import("./app-entry").catch((err: unknown) => {
    // Stale index.html after a deploy can point at a hashed chunk
    // that no longer exists; one guarded reload fetches fresh HTML.
    const KEY = "tsumiki-chunk-reload";
    if (!sessionStorage.getItem(KEY)) {
      sessionStorage.setItem(KEY, "1");
      window.location.reload();
    }
    throw err;
  });

export const LazyApp = lazy(loadApp);

let preloaded = false;
export function preloadApp(): void {
  if (preloaded) return;
  preloaded = true;
  void loadApp().catch(() => {
    preloaded = false;
  });
}
