"use client";

import { useEffect } from "react";
import { usePersistent } from "../hooks/usePersistent";
import { usePlatform } from "../hooks/usePlatform";
import { navigateTarget } from "../lib/navigation";
import { onboardingLaterStore } from "../lib/onboarding";
import { DrawerHost } from "./drawers/DrawerHost";
import { AgentPage } from "./pages/agent/AgentPage";
import { ConnectorsPage } from "./pages/ConnectorsPage";
import { ExpertsPage } from "./pages/ExpertsPage";
import { HealthPage } from "./pages/HealthPage";
import { HomePage } from "./pages/HomePage";
import { LibraryPage } from "./pages/library/LibraryPage";
import { PluginsPage } from "./pages/PluginsPage";
import { SettingsPage, themeStore } from "./pages/SettingsPage";
import { SkillsPage } from "./pages/skills/SkillsPage";
import { UpdatesPage } from "./pages/updates/UpdatesPage";
import { UsagePage } from "./pages/usage/UsagePage";
import { PricingPage } from "./pages/pricing/PricingPage";

import { DataProvider, useData } from "./providers/DataProvider";
import { NavProvider, useNav } from "./providers/NavProvider";
import { ToastProvider } from "./providers/ToastProvider";
import { OnboardingSheet } from "./shell/OnboardingSheet";
import { Sidebar } from "./shell/Sidebar";
import { ErrorBoundary } from "./shell/ErrorBoundary";
import { ServiceGate } from "./shell/ServiceGate";
import { WorkbenchBridge } from "./shell/WorkbenchBridge";

function focusSearchSoon() {
  // The skills page mounts after the navigation renders; poll briefly for its input.
  let tries = 0;
  const attempt = () => {
    const input = document.getElementById("skill-search");
    if (input instanceof HTMLInputElement) {
      input.focus();
      input.select();
    } else if (tries++ < 20) {
      window.setTimeout(attempt, 16);
    }
  };
  attempt();
}

/** 密钥 lives in 连接器与 MCP now; a saved "secrets" route opens that tab. */
function SecretsRedirect() {
  const { go } = useNav();
  useEffect(() => {
    go("secrets");
  }, [go]);
  return null;
}

function CurrentPage() {
  const { route } = useNav();
  switch (route.page) {
    case "skills":
      return <SkillsPage />;
    case "library":
      return <LibraryPage />;
    case "plugins":
      return <PluginsPage />;
    case "experts":
      return <ExpertsPage />;
    case "connectors":
      return <ConnectorsPage />;
    case "secrets":
      return <SecretsRedirect />;
    case "updates":
      return <UpdatesPage />;
    case "usage":
      return <UsagePage />;
    case "pricing":
      return <PricingPage />;
    case "health":
      return <HealthPage />;
    case "settings":
      return <SettingsPage />;
    case "agent":
      return route.agentId ? <AgentPage key={route.agentId} agentId={route.agentId} /> : <HomePage />;
    default:
      return <HomePage />;
  }
}

function Shell() {
  const { route, go, drawer } = useNav();
  const { needsOnboarding, scan } = useData();
  const [theme] = usePersistent(themeStore);
  const platform = usePlatform();
  // 稍后再说 (or Esc / the backdrop) is remembered: no sheet at the next start, a banner on 概览 instead.
  const [later, setLater] = usePersistent(onboardingLaterStore);

  useEffect(() => {
    const root = document.documentElement;
    if (theme === "light" || theme === "dark") root.dataset.theme = theme;
    else delete root.dataset.theme;
  }, [theme]);
  // Windows-only styles (thin scrollbars) key off <html data-platform>.
  useEffect(() => {
    document.documentElement.dataset.platform = platform;
  }, [platform]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        go("skills");
        focusSearchSoon();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [go]);

  // The desktop menu (设置… ⌘,) asks for a page; the web build has no bridge.
  useEffect(() => {
    const bridge = (window as { skillManagerDesktop?: { onNavigate?: (callback: (target: unknown) => void) => unknown } }).skillManagerDesktop;
    if (typeof bridge?.onNavigate !== "function") return undefined;
    const unsubscribe = bridge.onNavigate((raw) => {
      const target = navigateTarget(raw);
      if (target) go(target.page, target.section ? { section: target.section } : {});
    });
    return typeof unsubscribe === "function" ? (unsubscribe as () => void) : undefined;
  }, [go]);

  const showOnboarding = needsOnboarding && later !== "1" && Boolean(scan.data);
  const pageKey = route.page === "agent" ? `agent:${route.agentId}` : route.page;
  const drawerKey = drawer ? `${drawer.kind}:${drawer.id}` : "none";
  return (
    <div className="app-shell" data-page={route.page}>
      <Sidebar />
      <main className="main" id="main" aria-busy={!scan.data}>
        <ServiceGate>
          <ErrorBoundary key={pageKey}>
            <CurrentPage key={pageKey} />
          </ErrorBoundary>
        </ServiceGate>
        <ErrorBoundary quiet key={drawerKey}>
          <DrawerHost />
        </ErrorBoundary>
      </main>
      {showOnboarding ? (
        <OnboardingSheet onLater={() => setLater("1")} />
      ) : null}
      <WorkbenchBridge />
    </div>
  );
}

export function App() {
  return (
    <ToastProvider>
      <NavProvider>
        <DataProvider>
          <Shell />
        </DataProvider>
      </NavProvider>
    </ToastProvider>
  );
}
