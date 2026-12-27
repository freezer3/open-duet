import { useSyncExternalStore } from "react";

// Text the user typed and has not sent yet. It outlives a card change, a rebuilt
// card, another page of the app and a reload, and goes only when a send is confirmed.
// localStorage, because a phone ends the installed app's session in the background.
const PREFIX = "radar-draft:";
const MAX_AGE_MS = 14 * 86_400_000;
/** `sent`: a send of exactly this text started and nobody has said yet how it ended. */
type Draft = { text: string; sent: boolean };
const memory = new Map<string, Draft>();
const listeners = new Set<() => void>();
let restored = false;

function parseDraft(raw: string | null): (Draft & { at: number }) | null {
  try {
    const saved = JSON.parse(raw ?? "") as { text?: unknown; at?: unknown; sent?: unknown } | null;
    return typeof saved?.text === "string" && typeof saved.at === "number" ? { text: saved.text, at: saved.at, sent: saved.sent === true } : null;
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
        if (saved && Date.now() - saved.at < MAX_AGE_MS) memory.set(key.slice(PREFIX.length), { text: saved.text, sent: saved.sent });
        else window.localStorage.removeItem(key);
      }
    } catch { /* storage blocked: drafts live in memory only */ }
    // Another tab sent or edited the same text.
    window.addEventListener("storage", ({ key, newValue }) => {
      if (!key?.startsWith(PREFIX)) return;
      const saved = parseDraft(newValue);
      if (saved) memory.set(key.slice(PREFIX.length), { text: saved.text, sent: saved.sent });
      else memory.delete(key.slice(PREFIX.length));
      listeners.forEach((notify) => notify());
    });
  }
  return memory;
}

function store(key: string, draft: Draft | null) {
  if (draft === null) drafts().delete(key);
  else drafts().set(key, draft);
  try {
    if (draft === null) window.localStorage.removeItem(PREFIX + key);
    else window.localStorage.setItem(PREFIX + key, JSON.stringify({ ...draft, at: Date.now() }));
  } catch { /* storage blocked or full: the copy in memory stays */ }
  listeners.forEach((notify) => notify());
}

export function readDraft(key: string): string | null {
  return drafts().get(key)?.text ?? null;
}

export function writeDraft(key: string, text: string | null) {
  store(key, text === null ? null : { text, sent: false });
}

/** Call with true before a send and with false once the server refused it for sure. */
export function markDraftSent(key: string, sent: boolean) {
  const draft = drafts().get(key);
  if (draft) store(key, { ...draft, sent });
}

export function hasDrafts(keyStart: string) {
  return [...drafts().keys()].some((key) => key.startsWith(keyStart));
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

export function useDraftMaybeSent(key: string): boolean {
  return useSyncExternalStore(subscribe, () => drafts().get(key)?.sent ?? false, () => false);
}
