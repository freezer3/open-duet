"use client";

import Link from "next/link";
import { useState } from "react";
import type { Topic } from "../../lib/card-cluster";
import { readDraft, useDraft, writeDraft } from "../../lib/drafts";
import { ApiError, fetchJson, postJson } from "../../lib/fetch-json";
import { useJson } from "../../lib/use-json";

type Section = "dream" | "topics";
type Draft = { id?: string; label: string; hint: string };

/** The editor opens under the list, on a phone below the screen. */
const showEditor = (editor: HTMLElement | null) => editor?.scrollIntoView({ block: "nearest" });

export default function SettingsPage() {
  const [topicsRevision, setTopicsRevision] = useState(0);
  const state = useJson<{ context: { text: string } | null }>("/api/state?view=working&light=1", "context");
  const list = useJson<{ topics: Topic[] }>("/api/topics", "topics", topicsRevision);
  const topics = list.data?.topics ?? [];
  // null = untouched, so the box shows what is saved.
  const dreamDraft = useDraft("dream");
  const [justSavedDream, setJustSavedDream] = useState<string | null>(null);
  const savedDream = justSavedDream ?? state.data?.context?.text ?? "";
  const dream = dreamDraft ?? savedDream;
  const [editing, setEditing] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ section: Section; text: string } | null>(null);

  async function save(section: Section, write: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await write();
      return true;
    } catch (failure) {
      const refused = failure instanceof ApiError && failure.status !== null && failure.status < 500;
      const unclear = failure instanceof ApiError && failure.status === null;
      setError({
        section,
        text: refused ? `That was not saved. ${failure.message}`
          : unclear ? "Could not confirm that it was saved. What you typed is still here. Try again in a moment."
            : "That was not saved. What you typed is still here. Try again in a moment.",
      });
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function saveDream() {
    const text = dream.trim();
    if (!text || text === savedDream.trim()) return;
    if (!(await save("dream", () => postJson<{ ok: boolean }>("/api/context", "ok", { text })))) return;
    setJustSavedDream(text);
    // Keep what was typed while the save was on its way.
    if (readDraft("dream")?.trim() === text) writeDraft("dream", null);
  }
  async function saveTopic() {
    if (!editing || !editing.label.trim()) return;
    const sent = editing;
    if (!await save("topics", () => postJson<{ ok: boolean }>("/api/topics", "ok", sent))) return;
    setEditing((current) => (current === sent ? null : current));
    setTopicsRevision((current) => current + 1);
  }
  async function removeTopic(id: string) {
    if (!window.confirm("Remove this topic? Its cards stay and show under All until they are refiled.")) return;
    if (await save("topics", () => fetchJson<{ ok: boolean }>(`/api/topics?id=${encodeURIComponent(id)}`, "ok", { method: "DELETE" }))) setTopicsRevision((current) => current + 1);
  }

  const dreamChanged = dream.trim() !== savedDream.trim();
  return (
    <main className="stats-shell settings-shell">
      <header className="stats-header">
        <Link href="/" className="stats-back">← Back</Link>
        <h1 className="settings-title">Settings</h1>
        <span />
      </header>
      {(state.failed || list.failed) && <p className="stats-loading" role="status">Can’t load your settings right now. Retrying…</p>}

      <section className="settings-block">
        <div className="settings-head">
          <h2>My dream</h2>
          <p>Your goals and priorities. Your coding agent reads this before finding ideas and keeps its private profile up to date. Edit it whenever your priorities change.</p>
        </div>
        <textarea className="settings-dream" value={dream} disabled={!state.data} onChange={(event) => writeDraft("dream", event.target.value)} placeholder="What you are aiming at, what to keep monitoring, what to leave alone." />
        {error?.section === "dream" && <p className="radar-task-error" role="alert">{error.text}</p>}
        <div className="settings-actions">
          {dreamChanged && dreamDraft !== null && <><span role="status">Not saved yet</span><button disabled={busy} onClick={() => { if (window.confirm("Discard what you typed and show the saved text?")) writeDraft("dream", null); }}>Discard edit</button></>}
          <button className="is-dark" disabled={!dreamChanged || busy} onClick={() => void saveDream()}>{dreamChanged ? "Save dream" : "Saved"}</button>
        </div>
      </section>

      <section className="settings-block">
        <div className="settings-head">
          <h2>Topics</h2>
          <p>Name a topic and describe it. Your agent uses these topics when making cards.</p>
        </div>
        <ul className="settings-topics">
          {topics.map((t) => (
            <li key={t.id}>
              <div>
                <strong>{t.label}</strong>
                <span>{t.hint || "no description"}</span>
              </div>
              <div className="settings-row-actions">
                <button onClick={() => setEditing({ id: t.id, label: t.label, hint: t.hint })}>Edit</button>
                <button className="is-danger" onClick={() => void removeTopic(t.id)}>Remove</button>
              </div>
            </li>
          ))}
        </ul>
        {error?.section === "topics" && <p className="radar-task-error" role="alert">{error.text}</p>}
        {editing ? (
          <div className="settings-editor" key={editing.id} ref={showEditor}>
            <label><span>Name</span><input value={editing.label} onChange={(e) => setEditing({ ...editing, label: e.target.value })} placeholder="e.g. Hiring" /></label>
            <label><span>Description</span><input value={editing.hint} onChange={(e) => setEditing({ ...editing, hint: e.target.value })} placeholder="What belongs here" maxLength={120} /></label>
            <div className="settings-actions">
              <button onClick={() => setEditing(null)}>Cancel</button>
              <button className="is-dark" disabled={!editing.label.trim() || busy} onClick={() => void saveTopic()}>{editing.id ? "Save topic" : "Add topic"}</button>
            </div>
          </div>
        ) : (
          <div className="settings-actions"><button className="is-dark" onClick={() => setEditing({ label: "", hint: "" })}>Add topic</button></div>
        )}
      </section>
    </main>
  );
}
