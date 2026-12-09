"use client";

import { useSyncExternalStore } from "react";
import type { PathHost } from "../lib/paths";
import { platformFrom, REVEAL_LABELS, type Platform } from "../lib/platform";

type RuntimeInfo = { platform?: string; home?: string | null };
type Bridge = { getRuntimeInfo?: () => Promise<RuntimeInfo | null | undefined> };

let current: Platform | null = null;
// Windows only: the desktop app tells its own window the home folder, so "~/…" paths can be
// shown in full (lib/paths). The local service never sends it; a browser never has it.
let pathHost: PathHost | null = null;
const listeners = new Set<() => void>();

function guess(): Platform {
  if (typeof navigator === "undefined") return "mac";
  const hinted = (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform;
  return platformFrom(hinted || navigator.platform || navigator.userAgent);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (current === null) {
    current = guess();
    // The desktop app knows for sure; ask once.
    const bridge = (window as unknown as { skillManagerDesktop?: Bridge }).skillManagerDesktop;
    bridge?.getRuntimeInfo?.()
      .then((info) => {
        const next = info?.platform ? platformFrom(info.platform) : current;
        const home = info?.platform === "win32" && typeof info.home === "string" && info.home ? info.home : null;
        if (next === current && !home) return;
        current = next;
        if (home) pathHost = { platform: "win32", home };
        listeners.forEach((item) => item());
      })
      .catch(() => {});
  }
  return () => listeners.delete(listener);
}

const snapshot = (): Platform => current ?? guess();

export function usePlatform(): Platform {
  return useSyncExternalStore(subscribe, snapshot, () => "mac");
}

/** Where "~" is on Windows (from the desktop app), else null: paths stay as "~/…". */
export function usePathHost(): PathHost | null {
  return useSyncExternalStore(subscribe, () => pathHost, () => null);
}

/** "在访达中显示" / "在资源管理器中显示" / "在文件管理器中显示". */
export function useRevealLabel(): string {
  return REVEAL_LABELS[usePlatform()];
}
