import { lazy, Suspense, type ComponentProps } from "react";
import type { Settings as SettingsPage } from "./settings/Settings";
import type { RoutinesView as RoutinesPage } from "./components/Routines";

// Settings and Routines are big and opened now and then, so they load when first opened instead
// of with the page. They're fetched once the page is idle too, so opening them rarely waits.

const loadSettings = () => import("./settings/Settings");
const loadRoutines = () => import("./components/Routines");
const LazySettings = lazy(() => loadSettings().then((m) => ({ default: m.Settings })));
const LazyRoutines = lazy(() => loadRoutines().then((m) => ({ default: m.RoutinesView })));

const idle = window.requestIdleCallback ?? ((fn: () => void) => window.setTimeout(fn, 2000));
idle(() => {
  void loadSettings();
  void loadRoutines();
});

export function Settings(props: ComponentProps<typeof SettingsPage>) {
  return (
    <Suspense fallback={null}>
      <LazySettings {...props} />
    </Suspense>
  );
}

export function RoutinesView(props: ComponentProps<typeof RoutinesPage>) {
  return (
    <Suspense fallback={<div className="splash" aria-busy="true" />}>
      <LazyRoutines {...props} />
    </Suspense>
  );
}
