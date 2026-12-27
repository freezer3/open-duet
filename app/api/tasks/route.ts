import { ensureDatabase } from "../../../db";
import { MAX_CONTEXT_LENGTH, MAX_TASK_LENGTH } from "../../../lib/task-submission";

function isSameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  return !origin || origin === new URL(request.url).origin;
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[character] ?? character);
}

function taskCard(task: string) {
  const safeTask = escapeHtml(task);
  return `<style>
    :host{display:block;font-family:system-ui,sans-serif;color:#202124}
    article{padding:28px}p{color:#61656a}h1{font-size:28px;line-height:1.3;white-space:pre-wrap;overflow-wrap:anywhere}
  </style><article><p>Task queued</p><h1>${safeTask}</h1></article>`;
}

export async function POST(request: Request) {
  if (!isSameOrigin(request)) return Response.json({ error: "Blocked origin" }, { status: 403 });
  const payload = (await request.json()) as { task?: string; context?: string };
  const task = payload.task?.trim() ?? "";
  const context = payload.context?.trim() ?? "";
  if (!task || task.length > MAX_TASK_LENGTH) return Response.json({ error: "Task must be 1–5000 characters." }, { status: 400 });
  if (context.length > MAX_CONTEXT_LENGTH) return Response.json({ error: "Context must be at most 40000 characters." }, { status: 400 });

  const db = await ensureDatabase();
  const latestContext = await db.prepare("SELECT text FROM contexts ORDER BY id DESC LIMIT 1").first<{ text: string }>();
  if (context && context !== latestContext?.text) {
    await db.prepare("INSERT INTO contexts (text) VALUES (?)").bind(context).run();
  }

  const taskKey = `user-task-${crypto.randomUUID()}`;
  const headline = task.replace(/\s+/g, " ").slice(0, 180).toWellFormed();
  const agentContext = JSON.stringify({
    kind: "user_task",
    task,
    generalContext: context || latestContext?.text || "",
    source: "Agency New Task",
  });
  const cardHtml = taskCard(task);
  const cardContext = JSON.stringify({
    idea: { id: 0, project: "Agency", category: "Quick task", headline, cardHtml, agentContext, sourceLabel: "User-created task", sourceUrl: "", dedupeKey: taskKey },
    task: { request: task, generalContext: context || latestContext?.text || "", source: "New Task" },
    click: { action: "task", label: "New Task", instruction: task, note: "" },
  });
  // One transaction: a failed write must not leave a Working card that no job will ever finish.
  const [, created] = await db.batch<{ id: number; ideaId: number }>([
    db.prepare("INSERT INTO ideas (project, category, headline, why_matters, impact, finished_work, primary_action, secondary_action, external_action, card_html, agent_context, score, rise_reach, rise_impact, rise_strategic_fit, rise_ease, source_label, source_url, agent_name, preview_kind, preview_title, preview_body, preview_asset, dedupe_key, status) VALUES ('Agency', 'Quick task', ?, '', '', '', '', '', '', ?, ?, 0, 0, 0, 0, 0, 'User-created task', '', 'Agency · Task Runner', 'html', '', '', '', ?, 'working')")
      .bind(headline, cardHtml, agentContext, taskKey),
    db.prepare("INSERT INTO agent_jobs (idea_id, action, button_label, instruction, user_feedback, card_context) SELECT id, 'task', 'New Task', ?, '', json_set(?, '$.idea.id', id) FROM ideas WHERE dedupe_key = ? RETURNING id, idea_id AS ideaId")
      .bind(task, cardContext, taskKey),
  ]);
  const job = created.results[0];
  if (!job?.id) return Response.json({ error: "Task could not be queued." }, { status: 500 });

  return Response.json({ ok: true, ideaId: job.ideaId, jobId: job.id }, { status: 201 });
}
