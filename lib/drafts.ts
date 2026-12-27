import { useSyncExternalStore } from "react";

// Text the user typed and has not sent yet. It outlives a card change, a rebuilt
// card, another page of the app and a reload, and goes only when a send is confirmed.
// localStorage, because a phone ends the installed app's session in the background.
const PREFIX = "radar-draft:";
const MAX_AGE_MS = 14 * 86_400_000;
const memory = new Map<string, string>();
const listeners = new Set<() => void>();
let restored = false;

function parseDraft(raw: string | null): { text: string; at: number } | null {
  try {
    const saved = JSON.parse(raw ?? "") as { text?: unknown; at?: unknown } | null;
    return typeof saved?.text === "string" && typeof saved.at === "number" ? { text: saved.text, at: saved.at } : null;
  } catch {
    return null;
  }
}

function drafts() {
  if (!restored && typeof window !== "undefined") {
    restored = true;
    try {
      for (const key of Object.keys(window.localStorage)) {
        if (!key.startsWith(PREFIX)) continue;
        const saved = parseDraft(window.localStorage.getItem(key));
        if (saved && Date.now() - saved.at < MAX_AGE_MS) memory.set(key.slice(PREFIX.length), saved.text);
        else window.localStorage.removeItem(key);
      }
    } catch { /* storage blocked: drafts live in memory only */ }
  }
  return memory;
}

export function readDraft(key: string): string | null {
  return drafts().get(key) ?? null;
}

export function writeDraft(key: string, text: string | null) {
  if (text === null) drafts().delete(key);
  else drafts().set(key, text);
  try {
    if (text === null) window.localStorage.removeItem(PREFIX + key);
    else window.localStorage.setItem(PREFIX + key, JSON.stringify({ text, at: Date.now() }));
  } catch { /* storage blocked or full: the copy in memory stays */ }
  listeners.forEach((notify) => notify());
}

export function dropDrafts(keyStart: string) {
  for (const key of [...drafts().keys()]) {
    if (key.startsWith(keyStart)) writeDraft(key, null);
  }
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
}

export function useDraft(key: string): string | null {
  return useSyncExternalStore(subscribe, () => readDraft(key), () => null);
}
