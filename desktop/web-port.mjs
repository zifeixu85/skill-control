import net from "node:net";

// The packaged UI listens on a fixed loopback port when it is free, so other local apps that
// embed Skill Control (for example a workbench shell that frames local pages) can find it.
// SKILL_MANAGER_DESKTOP_WEB_PORT still overrides it; if the preferred port is taken the UI
// falls back to a random free port, as before.
export const DEFAULT_WEB_PORT = 43111;

export function portIsFree(port, host = "127.0.0.1") {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.unref();
    probe.once("error", () => resolve(false));
    probe.listen(port, host, () => probe.close(() => resolve(true)));
  });
}

/** The port to start the UI on: an explicit one as is; otherwise the default when free, else 0 (random). */
export async function chooseWebPort(explicit, { host = "127.0.0.1", preferred = DEFAULT_WEB_PORT, isFree = portIsFree } = {}) {
  if (explicit) return explicit;
  return (await isFree(preferred, host)) ? preferred : 0;
}
