"use client";

import Link from "next/link";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { cardDraftKey, keepSelectedCard, nextCardAfterRemoval } from "../lib/card-focus";
import { cardShortcut } from "../lib/card-shortcut";
import { clusterForCard, type Topic } from "../lib/card-cluster";
import { dropDrafts, hasDrafts, markDraftSent, readDraft, useDraft, useDraftMaybeSent, writeDraft } from "../lib/drafts";
import { ApiError, fetchJson, postJson, RETRY_MS } from "../lib/fetch-json";
import { compareByImpact, impactPoints } from "../lib/rise";
import { MAX_TASK_LENGTH, submitNewTask } from "../lib/task-submission";
import { useJson } from "../lib/use-json";

type Idea = {
  id: number;
  version: number;
  project: string;
  category: string;
  headline: string;
  cardHtml: string;
  agentContext: string;
  score: number;
  riseReach: number;
  riseImpact: number;
  riseStrategicFit: number;
  riseEase: number;
  sourceLabel: string;
  sourceUrl: string;
  agentName: string;
  createdAt: string;
  status: "new" | "working" | "done";
  jobId: number | null;
  jobStatus: "queued" | "running" | "done" | "failed" | null;
  jobOutcome: "completed" | "review" | "blocked" | null;
  jobResult: string | null;
  jobLabel: string | null;
  jobUpdatedAt: string | null;
  decisionActiveMs: number | null;
  decisionWallMs: number | null;
  decisionAction: "do" | "change" | "no" | null;
  decisionEstimateMs: number | null;
  decisionEstimateReason: string;
};

type RadarState = {
  context: { text: string; createdAt: string } | null;
  topics: Topic[];
  ideas: Idea[];
  laneCounts: Record<Idea["status"], number>;
  jobs: { queued: number; running: number };
  completionStats: { verified: number; legacy: number; reviewReady: number; dismissed: number; points: number; pointsToday: number; verifiedToday: number };
  decisionMetrics: {
    tracked: number;
    accepted: number;
    changed: number;
    rejected: number;
    parked: number;
    medianActiveMs: number | null;
    medianAcceptedActiveMs: number | null;
    medianFastWallMs: number | null;
    medianFirstActionMs: number | null;
    medianEstimateErrorMs: number | null;
  };
};

type CardAction = {
  action: "do" | "open";
  label?: string;
  prompt?: string;
  url?: string;
  note?: string;
};

// Editable parts of a card (a draft in a textarea, a select for a missing detail) carry
// data-radar-field="<name>". Their current values travel with the clicked action, so the
// agent acts on what the user sees and edited, not on the original card text.
function hasValue(field: Element): field is HTMLTextAreaElement | HTMLInputElement | HTMLSelectElement {
  return field instanceof HTMLTextAreaElement || field instanceof HTMLInputElement || field instanceof HTMLSelectElement;
}

function fieldText(field: HTMLElement) {
  return hasValue(field) ? field.value : field.innerText;
}

function cardFieldValues(root: ShadowRoot): string {
  return Array.from(root.querySelectorAll<HTMLElement>("[data-radar-field]"), (field) => (
    `[${field.dataset.radarField}]\n${fieldText(field).trim()}`
  )).join("\n\n");
}

const noteKey = (card: { id: number }) => `note:${cardDraftKey(card)}`;
// Edits belong to one version of a card, so an old edit never hides an agent's new text.
const fieldKeyStart = (cardId: number, version?: number) => `field:${cardId}:${version === undefined ? "" : `${version}:`}`;

// True while the user is typing, also inside a card.
function isTyping() {
  let focused = document.activeElement;
  while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
  return focused instanceof HTMLElement && (focused.isContentEditable || focused.matches("input, textarea, select"));
}

// A click that got no clear yes. Later refreshes tell whether the card has a decision.
type UnsettledClick = { target: Idea; next: Idea | null; refused: boolean; sentNote: string | null };

type AttentionTracker = {
  id: number;
  version: number;
  lastInteractionAt: number;
  lastTickAt: number;
  pendingActiveMs: number;
  totalActiveMs: number;
};

const emptyState: RadarState = {
  context: null,
  topics: [],
  ideas: [],
  laneCounts: { new: 0, working: 0, done: 0 },
  jobs: { queued: 0, running: 0 },
  completionStats: { verified: 0, legacy: 0, reviewReady: 0, dismissed: 0, points: 0, pointsToday: 0, verifiedToday: 0 },
  decisionMetrics: {
    tracked: 0,
    accepted: 0,
    changed: 0,
    rejected: 0,
    parked: 0,
    medianActiveMs: null,
    medianAcceptedActiveMs: null,
    medianFastWallMs: null,
    medianFirstActionMs: null,
    medianEstimateErrorMs: null,
  },
};

function formatDuration(milliseconds: number | null) {
  if (milliseconds === null || !Number.isFinite(milliseconds)) return "—";
  const seconds = Math.max(0, Math.round(milliseconds / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  return `${Math.round(minutes / 60)}h`;
}

function decisionLabel(action: Idea["decisionAction"]) {
  if (action === "do") return "Accepted";
  if (action === "no") return "Skipped";
  return "Changed";
}


type SortKey = "newest" | "score" | "effort";
type SortMode = { key: SortKey; dir: "desc" | "asc" };
const SORT_KEY = "radar-sort-v2";
const DEFAULT_SORT: SortMode = { key: "score", dir: "desc" };
const SENDING = "Sending…";
const MAYBE_SENT = "This may already be sent. Check Working before you send it again.";
// After a decision the next card slides under the finger: a second tap there is not a decision about it.
const TAP_REST_MS = 700;
// Screens for fingers get bigger fields and let long content wrap. iOS zooms the page on any field under 16px.
const CARD_TOUCH_CSS = "@media (pointer:coarse){input,textarea,select,[contenteditable]{font-size:max(16px,1em)!important}select:not([multiple]){appearance:none;min-height:44px;padding-right:32px!important;background-image:url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12'%3E%3Cpath d='M2 4l4 4 4-4' fill='none' stroke='%23777' stroke-width='1.6'/%3E%3C/svg%3E\")!important;background-repeat:no-repeat!important;background-position:right 12px center!important;background-size:12px!important}summary{padding-block:11px}}@media (max-width:640px){:host{overflow-wrap:break-word}input,textarea,select{max-width:100%!important}img,svg,video{max-width:100%;height:auto}pre{white-space:pre-wrap;overflow-wrap:anywhere}table{display:block;max-width:100%;overflow-x:auto}}";

const isTouch = () => typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches;

function readSortMode(): SortMode {
  try {
    const raw = typeof window !== "undefined" ? window.localStorage.getItem(SORT_KEY) : null;
    const parsed = raw ? (JSON.parse(raw) as Partial<SortMode>) : null;
    if (parsed && (parsed.key === "newest" || parsed.key === "score" || parsed.key === "effort") && (parsed.dir === "asc" || parsed.dir === "desc")) return { key: parsed.key, dir: parsed.dir };
  } catch { /* private mode */ }
  return DEFAULT_SORT;
}

// Newest = the card an agent created or replaced most recently (created_at resets on every replacement).
function compareByNewest(left: Idea, right: Idea) {
  return (right.createdAt ?? "").localeCompare(left.createdAt ?? "") || right.id - left.id;
}

// Cards without an agent estimate come last.
function compareByEffort(left: Idea, right: Idea) {
  return (left.decisionEstimateMs ?? Infinity) - (right.decisionEstimateMs ?? Infinity) || right.id - left.id;
}

function ideasForView(ideas: Idea[], view: Idea["status"], sort: SortMode = DEFAULT_SORT) {
  const compare = sort.key === "newest" ? compareByNewest : sort.key === "effort" ? compareByEffort : compareByImpact;
  return ideas.filter((idea) => idea.status === view).toSorted((left, right) => {
    if (sort.key === "effort") {
      if (left.decisionEstimateMs === null) return right.decisionEstimateMs === null ? right.id - left.id : 1;
      if (right.decisionEstimateMs === null) return -1;
    }
    return sort.dir === "asc" ? -compare(left, right) : compare(left, right);
  });
}

function summarizeJobResult(result: string) {
  const firstLine = result
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:[-*#>]+|\d+[.)])\s*/, "").trim())
    .find(Boolean) ?? "";
  if (firstLine.length <= 180) return firstLine;
  const clipped = firstLine.slice(0, 177);
  const lastSpace = clipped.lastIndexOf(" ");
  return `${clipped.slice(0, lastSpace > 120 ? lastSpace : 177)}…`;
}

function AgentCard({ idea, actionable, onAction, onInteraction, onMoved }: { idea: Idea; actionable: boolean; onAction: (action: CardAction) => void; onInteraction: (action: string, label: string) => void; onMoved?: () => void }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const renderedCardIdRef = useRef<number | null>(null);
  const renderedVersionRef = useRef(0);
  const onActionRef = useRef(onAction);
  const onInteractionRef = useRef(onInteraction);

  useEffect(() => {
    onActionRef.current = onAction;
    onInteractionRef.current = onInteraction;
  }, [onAction, onInteraction]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    const detailsState = renderedCardIdRef.current === idea.id
      ? new Map(Array.from(root.querySelectorAll("details"), (detail) => [detail.querySelector("summary")?.textContent, detail.open]))
      : new Map();
    root.innerHTML = `<style>:host{display:block;font-family:inherit}*{box-sizing:border-box}[data-radar-action]{min-height:44px;cursor:pointer}[data-radar-action="open"]{display:inline-flex!important;align-items:center;gap:.38em}[data-radar-action="open"]::after{content:"↗";font-size:.8em;line-height:1;opacity:.68;transform:translateY(-.08em)}${CARD_TOUCH_CSS}</style>${idea.cardHtml}`;
    root.querySelectorAll('[data-radar-action="change"], [data-radar-action="no"]').forEach((button) => button.remove());
    root.querySelectorAll("details").forEach((detail) => {
      const open = detailsState.get(detail.querySelector("summary")?.textContent);
      if (open !== undefined) detail.open = open;
    });
    // A card revised while the user is editing it keeps what they typed.
    const editedLive = renderedCardIdRef.current === idea.id && renderedVersionRef.current !== idea.version;
    root.querySelectorAll<HTMLElement>("[data-radar-field]").forEach((field) => {
      const key = fieldKeyStart(idea.id, idea.version) + field.dataset.radarField;
      const draft = readDraft(key) ?? (editedLive ? readDraft(fieldKeyStart(idea.id, renderedVersionRef.current) + field.dataset.radarField) : null);
      if (draft === null) return;
      if (editedLive) writeDraft(key, draft);
      if (hasValue(field)) field.value = draft;
      else field.innerText = draft;
    });
    if (renderedCardIdRef.current !== idea.id) host.scrollTop = 0;
    renderedCardIdRef.current = idea.id;
    renderedVersionRef.current = idea.version;
    root.querySelectorAll<HTMLElement>('[data-radar-action="open"]').forEach((button) => {
      if (!button.title) button.title = "Opens a link";
    });
    if (!actionable) {
      root.querySelectorAll<HTMLElement>("[data-radar-action]").forEach((button) => {
        if (button.dataset.radarAction === "open") return;
        button.setAttribute("aria-disabled", "true");
        button.style.pointerEvents = "none";
        button.style.opacity = "0.5";
      });
    }
    const click = (event: Event) => {
      const target = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-radar-action]") : null;
      if (!target) {
        const summary = event.target instanceof Element ? event.target.closest<HTMLElement>("summary") : null;
        if (summary) onInteractionRef.current("details", (summary.textContent || "Details").trim().slice(0, 120));
        return;
      }
      const action = target.dataset.radarAction;
      if (!action || !["do", "open"].includes(action)) return;
      if (!actionable && action !== "open") return;
      event.preventDefault();
      onActionRef.current({
        action: action as CardAction["action"],
        label: (target.getAttribute("aria-label") || target.textContent || "").trim(),
        prompt: target.dataset.radarPrompt || "",
        url: target.dataset.radarUrl || "",
        note: cardFieldValues(root),
      });
    };
    const input = (event: Event) => {
      const field = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-radar-field]") : null;
      if (field) writeDraft(fieldKeyStart(idea.id, idea.version) + field.dataset.radarField, fieldText(field));
    };
    root.addEventListener("click", click);
    root.addEventListener("input", input);
    // A picture that loads late pushes the buttons below it down.
    const moved = new ResizeObserver(() => onMoved?.());
    for (const part of root.children) moved.observe(part);
    return () => {
      moved.disconnect();
      root.removeEventListener("input", input);
      root.removeEventListener("click", click);
    };
  }, [actionable, idea.id, idea.version, idea.cardHtml, idea.jobOutcome, onMoved]);

  return (
    <div className="radar-agent-card">
      <div className="radar-agent-card-scroll" ref={hostRef} />
    </div>
  );
}


function dayKey(value: string | null) {
  if (!value) return "earlier";
  const date = new Date(value.includes("T") ? value : `${value.replace(" ", "T")}Z`);
  if (Number.isNaN(date.getTime())) return "earlier";
  return date.toLocaleDateString("en-CA");
}

function dayLabel(key: string) {
  if (key === "earlier") return "Earlier";
  const today = new Date().toLocaleDateString("en-CA");
  const yesterday = new Date(Date.now() - 86_400_000).toLocaleDateString("en-CA");
  if (key === today) return "Today";
  if (key === yesterday) return "Yesterday";
  return new Date(`${key}T12:00:00`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}

function DoneCard({ idea, onAction, onInteraction }: { idea: Idea; onAction: (action: CardAction) => void; onInteraction: (action: string, label: string) => void }) {
  const { data, failed } = useJson<{ ideas: Idea[] }>(`/api/state?view=done&only=${idea.id}`, "ideas");
  const cardHtml = data?.ideas[0]?.cardHtml || idea.cardHtml;
  if (cardHtml) return <AgentCard idea={{ ...idea, cardHtml }} actionable={false} onAction={onAction} onInteraction={onInteraction} />;
  return <p className="radar-done-empty">{failed ? "Can’t load this card right now. Retrying…" : "Loading card…"}</p>;
}

function DoneList({ ideas, stale, loading, topics, onAction, onInteraction }: { ideas: Idea[]; stale: boolean; loading: boolean; topics: Topic[]; onAction: (idea: Idea, action: CardAction) => void; onInteraction: (idea: Idea, action: string, label: string) => void }) {
  const [day, setDay] = useState<string>("all");
  const [openId, setOpenId] = useState<number | null>(null);
  const groups = useMemo(() => {
    const map = new Map<string, Idea[]>();
    for (const idea of ideas) {
      const key = dayKey(idea.jobUpdatedAt);
      map.set(key, [...(map.get(key) ?? []), idea]);
    }
    return [...map.entries()].toSorted(([a], [b]) => (a === "earlier" ? 1 : b === "earlier" ? -1 : a < b ? 1 : -1));
  }, [ideas]);
  const shown = day === "all" ? groups : groups.filter(([key]) => key === day);
  const pointsFor = (idea: Idea) => (idea.jobOutcome === "completed" ? impactPoints(idea) : 0);
  return (
    <section className="radar-done">
      <nav className="radar-done-days" aria-label="Filter done by day">
        <button className={day === "all" ? "is-active" : ""} onClick={() => setDay("all")}>All <b>{ideas.length}</b></button>
        {groups.slice(0, 8).map(([key, items]) => (
          <button key={key} className={day === key ? "is-active" : ""} onClick={() => setDay(key)}>{dayLabel(key)} <b>{items.length}</b></button>
        ))}
      </nav>
      <div className="radar-done-scroll">
        {shown.map(([key, items]) => (
          <section key={key} className="radar-done-day">
            <h2>{dayLabel(key)} <span>{items.length} done · {items.reduce((sum, idea) => sum + pointsFor(idea), 0)} pts</span></h2>
            <ul>
              {items.map((idea) => {
                const cluster = clusterForCard(idea, topics) || "none";
                const open = openId === idea.id;
                return (
                  <li key={idea.id} className={open ? "is-open" : ""}>
                    <button className="radar-done-row" onClick={() => { setOpenId(open ? null : idea.id); onInteraction(idea, open ? "collapse" : "expand", "Done list"); }} aria-expanded={open}>
                      <i className={`is-${cluster}`} />
                      <strong>{idea.headline}</strong>
                      <span>{idea.jobLabel || decisionLabel(idea.decisionAction)}{idea.jobOutcome === "completed" ? " · verified" : idea.jobOutcome === "review" ? " · reviewed" : ""}{idea.decisionActiveMs ? ` · ${formatDuration(idea.decisionActiveMs)}` : ""}</span>
                      <em>{pointsFor(idea) ? `+${pointsFor(idea)}` : ""}</em>
                    </button>
                    {open && (
                      <div className="radar-done-card">
                        {idea.jobResult && <p className="radar-done-result">{summarizeJobResult(idea.jobResult)}</p>}
                        <DoneCard idea={idea} onAction={(action) => onAction(idea, action)} onInteraction={(action, label) => onInteraction(idea, action, label)} />
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        {!shown.length && <p className="radar-done-empty">{stale ? "Can’t load this list right now. Retrying…" : loading ? "Loading…" : "Nothing done on that day."}</p>}
      </div>
    </section>
  );
}

export function Agency() {
  const [data, setData] = useState<RadarState>(emptyState);
  const [view, setView] = useState<"new" | "working" | "done">("new");
  const [cluster, setCluster] = useState<string>("all");
  const [sort, setSort] = useState<SortMode>(readSortMode);
  const sortRef = useRef<SortMode>(sort);
  useEffect(() => {
    sortRef.current = sort;
    try { window.localStorage.setItem(SORT_KEY, JSON.stringify(sort)); } catch { /* private mode */ }
  }, [sort]);
  const [selectedIdea, setSelectedIdea] = useState<Idea | null>(null);
  // Poll responses may resolve after the user has already moved to another card.
  // Keep the navigation anchor outside React's render timing so a refresh can
  // never select a different card from the one the user is currently reading.
  const selectedIdeaRef = useRef<Idea | null>(null);
  const [composer, setComposer] = useState<"task" | "context" | null>(null);
  const [contextDraft, setContextDraft] = useState("");
  const taskDraft = useDraft("task") ?? "";
  const [taskSubmitting, setTaskSubmitting] = useState(false);
  const taskSubmittingRef = useRef(false);
  const [composerError, setComposerError] = useState("");
  const [sendingIds, setSendingIds] = useState<number[]>([]);
  const [message, setMessage] = useState<string | { problem: string }>("");
  // The lane the loaded cards belong to: until it matches the lane on screen, "empty" is not known yet.
  const [loadedView, setLoadedView] = useState<Idea["status"] | null>(null);
  const [loading, setLoading] = useState(true);
  // The last refresh failed: everything on screen stays, the poll keeps trying.
  const [stale, setStale] = useState(false);
  const staleRef = useRef(false);
  // The lane on screen now, for work that finishes after the user moved on.
  const viewRef = useRef(view);
  const composerRef = useRef(composer);
  useEffect(() => { viewRef.current = view; composerRef.current = composer; }, [view, composer]);
  const unsettledRef = useRef<UnsettledClick | null>(null);
  const sendingRef = useRef(new Set<number>());
  const tapRestUntilRef = useRef(0);
  const taskMaybeSent = useDraftMaybeSent("task");
  const [, setLiveDecision] = useState({ key: "", activeMs: 0 });
  const liveDecisionByCardRef = useRef<Record<string, number>>({});
  const attentionTrackerRef = useRef<AttentionTracker | null>(null);
  const loadRequestRef = useRef(0);
  // `?card=<id>` opens one exact card on first load, whatever lane it sits in.
  const deepLinkHandledRef = useRef(false);

  const selectIdea = useCallback((idea: Idea | null) => {
    const shown = selectedIdeaRef.current;
    const revised = idea !== null && idea.id === shown?.id && idea.version !== shown.version;
    if (revised && isTouch()) setMessage("This card was just updated. Read it again before you decide.");
    selectedIdeaRef.current = idea;
    setSelectedIdea(idea);
  }, []);

  const markStale = useCallback((next: boolean) => {
    staleRef.current = next;
    setStale(next);
  }, []);

  // Never throws: a failed read only marks the page stale.
  const load = useCallback(async (
    targetView: Idea["status"] = view,
    selection?: { preferred: Idea | null; excludeId?: number },
  ) => {
    const requestId = ++loadRequestRef.current;
    const stateUrl = new URL("/api/state", window.location.origin);
    stateUrl.searchParams.set("view", targetView);
    if (targetView === "done") stateUrl.searchParams.set("light", "1");
    const deepLinkedCardId = Number(new URLSearchParams(window.location.search).get("card"));
    const requestedCardId = selection?.preferred?.id
      ?? selectedIdeaRef.current?.id
      ?? (!deepLinkHandledRef.current && Number.isInteger(deepLinkedCardId) && deepLinkedCardId > 0 ? deepLinkedCardId : null);
    if (requestedCardId) stateUrl.searchParams.set("card", String(requestedCardId));
    let next: RadarState;
    try {
      next = await fetchJson<RadarState>(stateUrl, "ideas");
    } catch {
      if (requestId === loadRequestRef.current) markStale(true);
      return;
    }
    if (requestId !== loadRequestRef.current) return;
    markStale(false);
    if (!deepLinkHandledRef.current) {
      deepLinkHandledRef.current = true;
      const requestedId = Number(new URLSearchParams(window.location.search).get("card"));
      const requested = next.ideas.find((idea) => idea.id === requestedId);
      if (requested) {
        setData(next);
        setLoadedView(targetView);
        setView(requested.status);
        selectIdea(requested);
        setLoading(false);
        return;
      }
      // An app started from the Home Screen has no ?card=, so it opens where text is waiting.
      if (isTouch()) selectedIdeaRef.current = ideasForView(next.ideas, targetView, sortRef.current)
        .find((idea) => readDraft(noteKey(idea)) || hasDrafts(fieldKeyStart(idea.id, idea.version))) ?? null;
    }
    const visible = ideasForView(next.ideas, targetView, sortRef.current).filter((idea) => idea.id !== selection?.excludeId);
    setData(next);
    setLoadedView(targetView);
    const preferred = selection?.preferred;
    const anchor = selection ? visible.find((idea) => idea.id === preferred?.id) ?? null : selectedIdeaRef.current;
    selectIdea(keepSelectedCard(anchor, visible, next.ideas));
    setLoading(false);
    const unsettled = unsettledRef.current;
    if (!unsettled) return;
    if (selectedIdeaRef.current?.id !== unsettled.target.id) {
      unsettledRef.current = null;
      return;
    }
    const current = next.ideas.find((idea) => idea.id === unsettled.target.id);
    if (current && (current.status !== "working" || unsettled.target.status === "working")) return;
    unsettledRef.current = null;
    if (unsettled.refused) {
      setMessage({ problem: `Nothing sent: “${unsettled.target.headline}” already has a decision. Your text is still here.` });
      return;
    }
    dropDrafts(fieldKeyStart(unsettled.target.id));
    if (unsettled.sentNote !== null && readDraft(noteKey(unsettled.target))?.trim() === unsettled.sentNote) writeDraft(noteKey(unsettled.target), null);
    if (!current) selectIdea(visible.find((idea) => idea.id === unsettled.next?.id) ?? visible[0] ?? null);
    setMessage(`Your decision on “${unsettled.target.headline}” is already saved.`);
  }, [markStale, selectIdea, view]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (!selectedIdea) return;
    const url = new URL(window.location.href);
    url.searchParams.set("card", String(selectedIdea.id));
    window.history.replaceState(null, "", url);
  }, [selectedIdea]);

  useEffect(() => {
    let cancelled = false;
    let timer = 0;
    let run = 0;
    const refresh = async () => {
      window.clearTimeout(timer);
      const thisRun = ++run;
      await load();
      if (!cancelled && thisRun === run) timer = window.setTimeout(refresh, document.hidden ? 30000 : staleRef.current ? RETRY_MS : 10000);
    };
    // A phone freezes timers and drops connections in the background, so coming back reads at once.
    const wake = () => { if (!document.hidden) void refresh(); };
    timer = window.setTimeout(refresh, 0);
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("online", wake);
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("online", wake);
      window.clearTimeout(timer);
    };
  }, [load]);

  const laneIdeas = useMemo(() => ideasForView(data.ideas, view, sort), [data.ideas, view, sort]);
  const visibleIdeas = useMemo(
    () => (cluster === "all" ? laneIdeas : laneIdeas.filter((idea) => clusterForCard(idea, data.topics) === cluster)),
    [laneIdeas, cluster, data.topics],
  );
  const visibleIdeasRef = useRef(visibleIdeas);
  useEffect(() => { visibleIdeasRef.current = visibleIdeas; }, [visibleIdeas]);
  const clusterCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const topic of data.topics) counts[topic.id] = 0;
    for (const idea of laneIdeas) { const id = clusterForCard(idea, data.topics); if (id) counts[id] = (counts[id] ?? 0) + 1; }
    return counts;
  }, [laneIdeas, data.topics]);
  function selectCluster(next: string) {
    setComposer(null);
    recordCardInteraction(active, "lane", `cluster:${next}`);
    setCluster(next);
    const nextVisible = next === "all" ? laneIdeas : laneIdeas.filter((idea) => clusterForCard(idea, data.topics) === next);
    if (!active || !nextVisible.some((idea) => idea.id === active.id)) selectIdea(nextVisible[0] ?? null);
    setMessage("");
  }
  const laneCounts = data.laneCounts;
  const laneLoading = loadedView !== view;
  const active = selectedIdea;
  const selectedIndex = active === null ? -1 : visibleIdeas.findIndex((idea) => idea.id === active.id);
  const activeIndex = selectedIndex >= 0 ? selectedIndex : 0;
  const latestSelected = active ? data.ideas.find((idea) => idea.id === active.id) : undefined;
  const feedback = useDraft(active ? noteKey(active) : "") ?? "";
  const noteMaybeSent = useDraftMaybeSent(active ? noteKey(active) : "");
  const noteBoxRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const box = noteBoxRef.current;
    if (!box) return;
    box.style.height = "";
    if (feedback) box.style.height = `${Math.min(box.scrollHeight, 180)}px`;
  }, [feedback, active?.id]);
  const sending = active !== null && sendingIds.includes(active.id);
  const activeLiveState = latestSelected ?? active;
  const activeJob = activeLiveState?.jobId ? {
    id: activeLiveState.jobId,
    status: activeLiveState.jobStatus,
    outcome: activeLiveState.jobOutcome,
    result: activeLiveState.jobResult?.trim() ?? "",
    label: activeLiveState.jobLabel?.trim() ?? "",
  } : null;
  const jobInFlight = activeJob?.status === "queued" || activeJob?.status === "running";
  // On touch a decision waits a moment after anything that puts something else under the finger:
  // another card, new text on this one, a notice or a late picture that moves its buttons, a closed composer.
  const restTaps = useCallback(() => {
    if (isTouch()) tapRestUntilRef.current = Date.now() + TAP_REST_MS;
  }, []);
  useLayoutEffect(restTaps, [restTaps, active?.id, active?.version, view, composer, message, noteMaybeSent, jobInFlight]);
  const attentionIdeaId = active?.id ?? null;
  const attentionIdeaVersion = active?.version ?? null;
  const attentionDecisionAction = active?.decisionAction ?? null;
  const attentionInitialActiveMs = Number(active?.decisionActiveMs ?? 0);

  const takePendingActiveMs = useCallback((id: number, version: number, flush = true) => {
    const tracker = attentionTrackerRef.current;
    if (!tracker || tracker.id !== id || tracker.version !== version) return 0;
    const now = Date.now();
    const elapsed = Math.min(15_000, Math.max(0, now - tracker.lastTickAt));
    tracker.lastTickAt = now;
    if (document.visibilityState === "visible" && document.hasFocus() && now - tracker.lastInteractionAt <= 60_000) {
      tracker.pendingActiveMs += elapsed;
      tracker.totalActiveMs += elapsed;
      liveDecisionByCardRef.current[`${id}:${version}`] = tracker.totalActiveMs;
      setLiveDecision({ key: `${id}:${version}`, activeMs: tracker.totalActiveMs });
    }
    if (!flush) return 0;
    const pending = Math.min(15_000, Math.round(tracker.pendingActiveMs));
    tracker.pendingActiveMs = 0;
    return pending;
  }, []);

  useEffect(() => {
    if (attentionIdeaId === null || attentionIdeaVersion === null || attentionDecisionAction || composer) return;
    const id = attentionIdeaId;
    const version = attentionIdeaVersion;
    const now = Date.now();
    const totalActiveMs = Math.max(attentionInitialActiveMs, liveDecisionByCardRef.current[`${id}:${version}`] ?? 0);
    const tracker: AttentionTracker = { id, version, lastInteractionAt: now, lastTickAt: now, pendingActiveMs: 0, totalActiveMs };
    attentionTrackerRef.current = tracker;

    const sendAttention = (event: "view" | "active", activeMs = 0) => {
      void fetch("/api/ideas/attention", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, version, event, activeMs }),
        keepalive: true,
      }).catch(() => undefined);
    };
    const markInteraction = () => {
      if (attentionTrackerRef.current !== tracker) return;
      const interactionAt = Date.now();
      if (interactionAt - tracker.lastInteractionAt > 60_000) tracker.lastTickAt = interactionAt;
      tracker.lastInteractionAt = interactionAt;
    };
    const tick = () => {
      const activeMs = takePendingActiveMs(id, version);
      if (activeMs) sendAttention("active", activeMs);
    };

    sendAttention("view");
    const events: Array<keyof WindowEventMap> = ["pointerdown", "pointermove", "keydown", "scroll", "touchstart"];
    events.forEach((event) => window.addEventListener(event, markInteraction, { passive: true }));
    const displayTimer = window.setInterval(() => takePendingActiveMs(id, version, false), 1_000);
    const flushTimer = window.setInterval(tick, 5_000);
    return () => {
      window.clearInterval(displayTimer);
      window.clearInterval(flushTimer);
      events.forEach((event) => window.removeEventListener(event, markInteraction));
      const activeMs = takePendingActiveMs(id, version);
      if (activeMs) sendAttention("active", activeMs);
      if (attentionTrackerRef.current === tracker) attentionTrackerRef.current = null;
    };
  }, [attentionDecisionAction, attentionIdeaId, attentionIdeaVersion, attentionInitialActiveMs, composer, takePendingActiveMs]);

  const recordCardInteraction = useCallback((target: Idea | null, action: string, label: string) => {
    if (!target) return;
    const activeMs = takePendingActiveMs(target.id, target.version);
    void fetch("/api/ideas/attention", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: target.id, version: target.version, event: "interaction", action, label, activeMs }),
      keepalive: true,
    }).catch(() => undefined);
  }, [takePendingActiveMs]);

  const sendToAgent = useCallback(async (target: Idea, action: "do" | "change" | "no", label: string, prompt = "", note = "") => {
    if (sendingRef.current.has(target.id) || Date.now() < tapRestUntilRef.current) return false;
    sendingRef.current.add(target.id);
    setSendingIds([...sendingRef.current]);
    if (unsettledRef.current?.target.id === target.id) unsettledRef.current = null;
    const sendingNotice = window.setTimeout(() => setMessage(SENDING), isTouch() ? 0 : 400);
    const clickedView = viewRef.current;
    const fromNoteBox = action === "change" && note !== "";
    const activeMs = takePendingActiveMs(target.id, target.version);
    if (fromNoteBox) markDraftSent(noteKey(target), true);
    try {
      await postJson<{ ok: boolean }>("/api/ideas/action", "ok", { id: target.id, version: target.version, status: target.status, action, label, prompt, note, activeMs });
    } catch (error) {
      const tracker = attentionTrackerRef.current;
      if (tracker?.id === target.id && tracker.version === target.version) tracker.pendingActiveMs += activeMs;
      const status = error instanceof ApiError ? error.status : null;
      if (fromNoteBox && status !== null) markDraftSent(noteKey(target), false);
      const about = selectedIdeaRef.current?.id === target.id ? "" : `“${target.headline}”: `;
      const problem = about + (status === 409
        ? "Nothing sent. Check the current card and try again. Your draft is saved."
        : status === null
          ? action === "no"
            ? "Could not confirm the skip. If the card stays here, skip it again."
            : "Could not confirm that. Your text is still here; check that the card is not already in Working before you send it again."
          : "That did not reach the agent. Try once more. Your text is still here.");
      // On a phone the warning at the text box already says this, and there is no room to say it twice.
      setMessage(isTouch() && fromNoteBox && status === null && !about ? "" : { problem });
      // A click racing a revision is not approval for the new action: refresh
      // the card and never replay the click. Not awaited, because a server that
      // hangs must not keep the text box locked.
      if (selectedIdeaRef.current?.id === target.id) {
        unsettledRef.current = { target, next: nextCardAfterRemoval(target.id, visibleIdeasRef.current), refused: status === 409, sentNote: fromNoteBox ? note : null };
      }
      void load(viewRef.current);
      return false;
    } finally {
      window.clearTimeout(sendingNotice);
      sendingRef.current.delete(target.id);
      setSendingIds([...sendingRef.current]);
    }
    setMessage((current) => (current === SENDING ? "" : current));
    dropDrafts(fieldKeyStart(target.id));
    if (fromNoteBox) writeDraft(noteKey(target), null);
    // Out of the lane at once, so a slow refresh cannot offer a decided card again.
    const nextSelection = nextCardAfterRemoval(target.id, visibleIdeasRef.current);
    setData((current) => ({ ...current, ideas: current.ideas.filter((idea) => idea.id !== target.id) }));
    if (selectedIdeaRef.current?.id !== target.id || viewRef.current !== clickedView || (!fromNoteBox && isTyping())) {
      // The user moved on or is typing: a late answer must not move them.
      await load(viewRef.current);
      return true;
    }
    const comment = !fromNoteBox && readDraft(noteKey(target))?.trim() ? " Your typed comment was not sent." : "";
    setMessage(isTouch() ? `${action === "no" ? "Skipped" : "Sent"}: ${target.headline}${comment && `.${comment}`}` : "");
    if (fromNoteBox && document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const targetView = action === "no" ? clickedView : "new";
    const preferred = targetView === clickedView ? nextSelection : null;
    setView(targetView);
    selectIdea(preferred);
    await load(targetView, { preferred, excludeId: target.id });
    return true;
  }, [load, selectIdea, takePendingActiveMs]);

  const handleCardAction = useCallback((payload: CardAction) => {
      if (!active) return;
      const label = payload.label?.slice(0, 120) || payload.action;
      const prompt = payload.prompt?.slice(0, 5000) || "";
      if (payload.action === "open") {
        if (!payload.url) return;
        recordCardInteraction(active, "open", label);
        const url = new URL(payload.url, window.location.origin);
        if (url.protocol === "http:" || url.protocol === "https:") window.open(url.href, "_blank", "noopener,noreferrer");
        return;
      }
      void sendToAgent(active, payload.action, label, prompt, payload.note?.slice(0, 20000) || "");
  }, [active, recordCardInteraction, sendToAgent]);

  const submitFeedback = useCallback(() => {
    const note = feedback.trim();
    if (!active || !note || jobInFlight) return;
    void sendToAgent(active, "change", "New context", "", note);
  }, [active, feedback, jobInFlight, sendToAgent]);

  const submitImprove = useCallback(() => {
    if (!active || jobInFlight) return;
    void sendToAgent(active, "change", "Auto-improve", "Auto-improve this card using the Agency skill.");
  }, [active, jobInFlight, sendToAgent]);

  const submitSkip = useCallback(() => {
    if (active) void sendToAgent(active, "no", "Skip");
  }, [active, sendToAgent]);

  useEffect(() => {
    if (!active || composer) return;
    const shortcut = (event: KeyboardEvent) => {
      if (event.key === "Escape" && composer) {
        event.preventDefault();
        setComposer(null);
        return;
      }
      const action = cardShortcut({
        key: event.key,
        editable: event.composedPath().some((target) => target instanceof HTMLElement
          && (target.isContentEditable || target.matches("input, textarea, select"))),
        repeat: event.repeat,
        composing: event.isComposing,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
      });
      if (action === "skip") {
        event.preventDefault();
        submitSkip();
      } else if (action === "improve") {
        event.preventDefault();
        submitImprove();
      } else if (action === "previous") {
        event.preventDefault();
        move(-1);
      } else if (action === "next") {
        event.preventDefault();
        move(1);
      } else if (action === "focus") {
        const box = document.querySelector<HTMLTextAreaElement>(".radar-inline-change textarea");
        if (box && !box.readOnly) {
          event.preventDefault();
          box.focus();
        }
      }
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  }, [active, composer, submitImprove, submitSkip]);


  async function submitTell() {
    if (taskSubmittingRef.current) return;
    const task = taskDraft.trim();
    const dream = contextDraft.trim();
    if (composer === "task" ? !task : !dream) return;
    taskSubmittingRef.current = true;
    setTaskSubmitting(true);
    setComposerError("");
    try {
      if (composer === "task") {
        markDraftSent("task", true);
        const { jobId } = await submitNewTask(task);
        const newIdeas = ideasForView(data.ideas, "new", sort);
        const filtered = newIdeas.filter((idea) => cluster === "all" || clusterForCard(idea, data.topics) === cluster);
        const candidates = filtered.length ? filtered : newIdeas;
        const next = active ? nextCardAfterRemoval(active.id, candidates) ?? candidates[0] ?? null : candidates[0] ?? null;
        writeDraft("task", null);
        setMessage(`Task queued · #${jobId}. You can keep reviewing.`);
        if (composerRef.current !== "task") {
          // The user moved on while this was being saved: stay where they are.
          void load(viewRef.current);
          return;
        }
        if (!filtered.length) setCluster("all");
        setComposer(null);
        setView("new");
        selectIdea(next);
        void load("new", { preferred: next });
      } else {
        await postJson<{ ok: boolean }>("/api/context", "ok", { text: dream });
        setComposer(null);
        await load();
      }
    } catch (error) {
      if (composer === "task" && error instanceof ApiError && error.status !== null) markDraftSent("task", false);
      const problem = error instanceof ApiError && error.status === null
        ? "Could not confirm delivery. Your draft is still here; check Working before sending again."
        : error instanceof Error ? error.message : "Could not send. Your draft is still here.";
      setComposerError(problem);
      if (composer === "task" && !composerRef.current) setMessage({ problem: `Your new task was not sent, open New task to see it. ${problem}` });
    } finally {
      taskSubmittingRef.current = false;
      setTaskSubmitting(false);
    }
  }

  function move(direction: number) {
    if (!visibleIdeas.length) return;
    recordCardInteraction(active, direction > 0 ? "next" : "back", direction > 0 ? "Next card" : "Previous card");
    const currentIndex = active ? visibleIdeas.findIndex((idea) => idea.id === active.id) : -1;
    const startingIndex = currentIndex >= 0 ? currentIndex : direction > 0 ? -1 : 0;
    const nextIndex = (startingIndex + direction + visibleIdeas.length) % visibleIdeas.length;
    selectIdea(visibleIdeas[nextIndex]);
    setMessage("");
  }

  function selectView(next: "new" | "working" | "done") {
    setComposer(null);
    recordCardInteraction(active, "lane", next);
    setMessage("");
    if (next === view) return; // the way back from New task: the card stays
    setView(next);
    selectIdea(null);
  }

  function updateFeedback(value: string) {
    if (!active) return;
    writeDraft(noteKey(active), value);
  }

  function openNewTask() {
    recordCardInteraction(active, "new_task", "New Task");
    setMessage("");
    setContextDraft(data.context?.text ?? "");
    setComposer("task");
  }


  if (loading) return <main className="radar-loading" role="status">{stale ? "Agency is not answering yet. Retrying…" : "Opening Agency…"}</main>;
  if (!data.context?.text?.trim()) {
    return (
      <main className="radar-shell radar-first-run">
        <section className="radar-context">
          <header>
            <p>What&rsquo;s your dream right now?</p>
            <small>Your coding agent can learn this from your recent work and fill it in. Or write a few words below. This page saves your dream; your coding agent creates the cards.</small>
          </header>
          <textarea value={contextDraft} onChange={(event) => setContextDraft(event.target.value)} placeholder="What do you want to achieve? What should your agent pay attention to?" />
          {composerError && <p className="radar-task-error" role="alert">{composerError}</p>}
          <footer><div><button className="is-dark" disabled={taskSubmitting || !contextDraft.trim()} onClick={() => void submitTell()}>{taskSubmitting ? "Saving…" : "Save dream"}</button></div></footer>
        </section>
      </main>
    );
  }

  return (
    <main className="radar-shell">
      <header className="radar-header">
        <div className="radar-bar-left" aria-hidden="true" />
        <nav aria-label="Agency queue">
            <button aria-label={`New, ${laneCounts.new} tickets`} className={view === "new" ? "is-active" : ""} onClick={() => selectView("new")}>New <b>{laneCounts.new}</b></button>
            <button aria-label={`Working, ${laneCounts.working} tickets`} className={view === "working" ? "is-active" : ""} onClick={() => selectView("working")}>Working <b>{laneCounts.working}</b></button>
            <button aria-label={`Done, ${laneCounts.done} tickets`} className={view === "done" ? "is-active" : ""} onClick={() => selectView("done")}>Done <b>{laneCounts.done}</b></button>
        </nav>
        <div className="radar-header-right">
          {active && composer === null && view !== "done" && (
            <span className="radar-card-chips" title={`This card: score ${impactPoints(active)} of 10, about ${formatDuration(active.decisionEstimateMs)} to decide.`}>
              <span><b>{impactPoints(active)}</b><i>score</i></span>
              <span><b>{formatDuration(active.decisionEstimateMs)}</b><i>effort</i></span>
            </span>
          )}
          <Link className="radar-scores" href="/stats" title="Points today and all time. Opens stats.">
            <span className="is-today"><b>{data.completionStats.pointsToday.toLocaleString("en-US")}</b><i>today</i></span>
            <span><b>{data.completionStats.points.toLocaleString("en-US")}</b><i>total</i></span>
          </Link>
        </div>
      </header>


      <nav className="radar-clusters" aria-label="Filter by kind of work">
        <div className="radar-side-actions">
          <button className={`radar-tell${composer ? " is-open" : ""}`} disabled={taskSubmitting} onClick={() => (composer ? setComposer(null) : openNewTask())}>New task</button>
          <Link className="radar-settings-link" href="/settings">Settings</Link>
          <Link className="radar-settings-link radar-phone-only" href="/stats">Stats</Link>
        </div>
        <div className="radar-sort" role="group" aria-label="Sort">
          {([["newest", "Newest"], ["score", "Score"], ["effort", "Effort"]] as const).map(([key, label]) => {
            const activeKey = sort.key === key;
            return (
              <button
                key={key}
                className={activeKey ? "is-active" : ""}
                title={activeKey ? "Click again to flip the direction" : `Sort by ${label.toLowerCase()}`}
                onClick={() => {
                  setComposer(null);
                  const next: SortMode = activeKey ? { key, dir: sort.dir === "desc" ? "asc" : "desc" } : { key, dir: "desc" };
                  setSort(next);
                  const reordered = ideasForView(data.ideas, view, next).filter((idea) => cluster === "all" || clusterForCard(idea, data.topics) === cluster);
                  selectIdea(reordered[0] ?? null);
                  recordCardInteraction(active, "lane", `sort:${next.key}:${next.dir}`);
                }}
              >{label}{activeKey && <i aria-label={sort.dir === "desc" ? "descending" : "ascending"}>{sort.dir === "desc" ? "↓" : "↑"}</i>}</button>
            );
          })}
        </div>
        <button className={cluster === "all" ? "is-active" : ""} onClick={() => selectCluster("all")}>All <b>{laneLoading ? "…" : laneIdeas.length}</b></button>
        {data.topics.map((item) => (
          <button key={item.id} className={cluster === item.id ? "is-active" : ""} title={item.hint} onClick={() => selectCluster(item.id)}>
            {item.label} <b>{laneLoading ? "…" : clusterCounts[item.id] ?? 0}</b>
          </button>
        ))}
      </nav>

      {composer === "task" ? (
        <section className="radar-task" aria-busy={taskSubmitting}>
          <label className="is-once">
            <span>New task</span>
            <textarea value={taskDraft} disabled={taskSubmitting} maxLength={MAX_TASK_LENGTH} onChange={(event) => writeDraft("task", event.target.value)} placeholder="One task, in your words. Agency carries your dream with it." />
          </label>
          {composerError ? <p className="radar-task-error" role="alert">{composerError}</p>
            : taskMaybeSent && !taskSubmitting && <p className="radar-task-error" role="status">{MAYBE_SENT}</p>}
          <footer>
            <Link className="radar-settings-link" href="/settings">Edit my dream and topics in Settings</Link>
            <button className="is-dark" disabled={taskSubmitting || !taskDraft.trim()} onClick={() => void submitTell()}>{taskSubmitting ? "Sending…" : "Send"}</button>
          </footer>
        </section>
      ) : view === "done" ? (
        <DoneList ideas={visibleIdeas} stale={stale} loading={laneLoading} topics={data.topics} onAction={(idea, action) => { if (action.action === "open" && action.url) window.open(new URL(action.url, window.location.origin).toString(), "_blank", "noopener"); }} onInteraction={(idea, action, label) => recordCardInteraction(idea, action, label)} />
      ) : active ? (
        <section className="radar-workspace">
          {jobInFlight && <span className="radar-working" role="status">Agency is working on this card</span>}
          <section className={`radar-card-host${sending ? " is-sending" : ""}`}>
            <AgentCard idea={active} actionable={!jobInFlight} onMoved={restTaps} onAction={handleCardAction} onInteraction={(action, label) => recordCardInteraction(active, action, label)} />
          </section>

          {noteMaybeSent && !sending && <p className="radar-maybe-sent" role="status">{MAYBE_SENT}</p>}
          <section className="radar-inline-change">
            <textarea
              ref={noteBoxRef}
              aria-label="Change this card"
              value={feedback}
              rows={1}
              readOnly={jobInFlight || sending}
              onChange={(event) => { updateFeedback(event.target.value); }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || isTouch()) return;
                event.preventDefault();
                submitFeedback();
              }}
              placeholder={sending ? "Sending…" : jobInFlight
                ? "Agency is already changing this card."
                : isTouch() ? "Say what to change…" : "Add context or say what to change… Enter to start typing, Enter sends, Shift+Enter adds a line"}
            />
            <div className="radar-inline-actions">
              <button
                className="is-skip radar-shortcut-hint"
                disabled={sending}
                aria-keyshortcuts="S"
                aria-label="Skip this card"
                data-shortcut-hint="Skip · S"
                onClick={() => submitSkip()}
              ><svg viewBox="0 0 16 16" width="18" height="18" aria-hidden="true"><path d="M3 3l10 10M13 3L3 13" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" fill="none"/></svg><span className="radar-phone-only">Skip</span></button>
              <button
                className="is-improve radar-shortcut-hint"
                disabled={jobInFlight || sending}
                aria-keyshortcuts="I"
                onClick={() => submitImprove()}
                aria-label="Auto-improve this card"
                data-shortcut-hint="Auto-improve · I"
              ><span aria-hidden="true">✦</span> Auto-improve</button>
              <button
                className="is-send radar-shortcut-hint"
                disabled={jobInFlight || sending || !feedback.trim()}
                aria-label="Send"
                data-shortcut-hint="Send · Enter in feedback"
                onClick={() => submitFeedback()}
              ><svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M8 13V3M3.5 7.5L8 3l4.5 4.5" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" fill="none"/></svg></button>
            </div>
          </section>

          <div className="radar-next">
            <button className="radar-shortcut-hint" data-shortcut-hint="Previous card · ←" data-shortcut-side="start" aria-keyshortcuts="ArrowLeft" onClick={() => move(-1)} aria-label="Previous card">← Back</button>
            <span>{selectedIndex >= 0 ? `${activeIndex + 1} of ${visibleIdeas.length}` : `Pinned · ${visibleIdeas.length} ${view}`}<span className="radar-phone-only"> · score {impactPoints(active)} · {formatDuration(active.decisionEstimateMs)}</span></span>
            <button className="radar-shortcut-hint" data-shortcut-hint="Next card · →" aria-keyshortcuts="ArrowRight" onClick={() => move(1)} aria-label="Next card">Next →</button>
          </div>
        </section>
      ) : (
        <section className="radar-empty"><strong>{stale ? "Can’t load this list right now. Retrying…" : laneLoading || visibleIdeas.length ? "Loading…" : view === "new" ? "No new cards. Ask your coding agent to start Agency." : view === "working" ? "No agents working." : "Nothing done yet."}</strong></section>
      )}

      {!composer && message && <div className={`radar-message${typeof message === "string" ? "" : " is-problem"}`} role="status">{typeof message === "string" ? message : message.problem}</div>}

      <footer className="radar-footer">
        {stale ? <span role="status"><i className="is-stale" /> <span className="radar-desktop-only">Can’t refresh right now. Retrying on its own, your card and text stay here.</span><span className="radar-phone-only">Reconnecting…</span></span> : <><i /> {data.jobs.running ? `${data.jobs.running} jobs running` : data.jobs.queued ? `${data.jobs.queued} queued for your coding agent` : "No queued work"}
        {data.decisionMetrics.tracked > 0 && <> · you decide in {formatDuration(data.decisionMetrics.medianAcceptedActiveMs)} on average</>}</>}
      </footer>
    </main>
  );
}
