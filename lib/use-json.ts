import { useEffect, useState } from "react";
import { fetchJson, RETRY_MS } from "./fetch-json";

/** Reads `url` and keeps retrying until it works. The last good data stays on
 *  screen meanwhile. Change `revision` to read the same URL again. */
export function useJson<T extends object>(url: string, requiredKey: keyof T & string, revision = 0) {
  const [data, setData] = useState<T | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    let timer = 0;
    const read = async () => {
      try {
        const next = await fetchJson<T>(url, requiredKey);
        if (cancelled) return;
        setData(next);
        setFailed(false);
      } catch {
        if (cancelled) return;
        setFailed(true);
        timer = window.setTimeout(read, RETRY_MS);
      }
    };
    void read();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [url, requiredKey, revision]);
  return { data, failed };
}
