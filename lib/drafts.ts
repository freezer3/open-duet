import { useSyncExternalStore } from "react";

// Text the user typed and has not sent yet. It outlives a card change, a rebuilt
// card, another page of the app and a reload, and goes only when a send is confirmed.
const PREFIX = "radar-draft:";
const memory = new Map<string, string>();
const listeners = new Set<() => void>();
let restored = false;

function drafts() {
  if (!restored && typeof window !== "undefined") {
    restored = true;
    try {
      for (const key of Object.keys(window.sessionStorage)) {
        if (key.startsWith(PREFIX)) memory.set(key.slice(PREFIX.length), window.sessionStorage.getItem(key) ?? "");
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
    if (text === null) window.sessionStorage.removeItem(PREFIX + key);
    else window.sessionStorage.setItem(PREFIX + key, text);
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
