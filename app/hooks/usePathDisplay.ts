import { useMemo } from "react";
import { displayPath, displayPathsInText } from "../lib/paths";
import { usePathHost } from "./usePlatform";

export interface PathDisplay {
  /** One "~/…" path as this system writes it (full C:\Users\… path on Windows). */
  path: (value: string) => string;
  /** Every "~/…" path inside a sentence. */
  text: (value: string) => string;
}

/** Turns the service's "~/…" paths into what the user's system shows (see lib/paths). */
export function usePathDisplay(): PathDisplay {
  const host = usePathHost();
  return useMemo(
    () => ({
      path: (value: string) => displayPath(value, host),
      text: (value: string) => displayPathsInText(value, host),
    }),
    [host],
  );
}
