"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { BUILD_VERSION } from "../../lib/about";
import {
  contextMessage,
  createContextSender,
  createDebounced,
  NAVIGATE_TYPE,
  navigateTarget,
  parentMessageType,
  readyMessage,
  REFRESH_DEBOUNCE_MS,
  REFRESH_TYPE,
  resolveEmbedParent,
  type EmbedParent,
} from "../../lib/workbench-embed";
import { useData } from "../providers/DataProvider";
import { useNav } from "../providers/NavProvider";

/** The framing loopback page, read once per page load; null when not embedded (then nothing runs). */
function embedParent(): EmbedParent<Window> | null {
  if (typeof window === "undefined") return null;
  try {
    return resolveEmbedParent<Window>({
      self: window,
      parent: window.parent,
      ancestorOrigins: window.location.ancestorOrigins ?? null,
      referrer: document.referrer,
      selfOrigin: window.location.origin,
    });
  } catch {
    return null;
  }
}

/**
 * When a local workbench shell embeds this page (app/lib/workbench-embed.ts): says it is ready,
 * reports the page and the open skill, rescans on workbench:refresh (scroll and the open
 * inspector stay) and opens a page or skill on workbench:navigate. Renders nothing.
 */
export function WorkbenchBridge() {
  const { route, selectedSkillId, go } = useNav();
  const { viewsById, agentName, refresh } = useData();
  const target = useMemo(() => embedParent(), []);
  const sender = useMemo(() => (target ? createContextSender((message) => target.parent.postMessage(message, target.origin)) : null), [target]);
  const actions = useRef({ go, refresh });
  useEffect(() => {
    actions.current = { go, refresh };
  }, [go, refresh]);
  // Ready and the first context wait for the page's load event: a shell may clear a frame's
  // context when the frame finishes loading, so anything sent earlier would be lost.
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!target) return undefined;
    const rescan = createDebounced(() => void actions.current.refresh(true).catch(() => {}), { delay: REFRESH_DEBOUNCE_MS });
    const onMessage = (event: MessageEvent) => {
      const type = parentMessageType(event, target);
      if (type === REFRESH_TYPE) rescan.trigger();
      if (type === NAVIGATE_TYPE) {
        const next = navigateTarget(event.data);
        if (!next) return;
        if (next.page === "skills" && "skillId" in next) actions.current.go("skills", { skillId: next.skillId });
        else if (next.page === "agent" && "agentId" in next) actions.current.go("agent", { agentId: next.agentId });
        else actions.current.go(next.page);
      }
    };
    window.addEventListener("message", onMessage);
    const announce = () => {
      try {
        target.parent.postMessage(readyMessage(BUILD_VERSION), target.origin);
      } catch {
        // The shell is gone; it shows its own "not connected" state.
      }
      setLoaded(true);
    };
    if (document.readyState === "complete") announce();
    else window.addEventListener("load", announce, { once: true });
    return () => {
      window.removeEventListener("message", onMessage);
      window.removeEventListener("load", announce);
      rescan.cancel();
      sender?.cancel();
    };
  }, [target, sender]);

  const skillTitle = selectedSkillId ? viewsById.get(selectedSkillId)?.title || null : null;
  const screenAgent = route.page === "agent" ? route.agentId : null;
  useEffect(() => {
    if (!loaded) return;
    sender?.push(
      contextMessage({
        page: route.page,
        agentId: screenAgent,
        skillId: selectedSkillId,
        skillTitle,
        agentName: screenAgent ? agentName(screenAgent) : null,
      }),
    );
  }, [loaded, sender, route.page, screenAgent, selectedSkillId, skillTitle, agentName]);

  return null;
}
