import { env } from "cloudflare:workers";

export function getD1() {
  if (!env.DB) throw new Error("The local Agency database is unavailable.");
  return env.DB;
}

// The schema is prepared once per process and the status reconcile runs at most
// once a minute; every other request gets the handle straight back. Workers may
// not await a promise that another request started, so each request that finds
// the schema unprepared prepares it itself instead of sharing one promise.
const RECONCILE_INTERVAL_MS = 60_000;
let schemaReady = false;
let lastReconcileAt = 0;

export async function ensureDatabase() {
  const db = getD1();
  if (!schemaReady) {
    await prepareSchema(db);
    schemaReady = true;
  }
  if (Date.now() - lastReconcileAt > RECONCILE_INTERVAL_MS) {
    const previousReconcileAt = lastReconcileAt;
    lastReconcileAt = Date.now();
    // Upkeep must not take the page down: the next request tries it again.
    await reconcileCardStatus(db).catch((error) => {
      lastReconcileAt = previousReconcileAt;
      console.error("Card status reconcile failed:", error);
    });
  }
  return db;
}

type Database = ReturnType<typeof getD1>;

async function addColumn(db: Database, statement: string) {
  try {
    await db.prepare(statement).run();
  } catch (error) {
    // Another request preparing the same database added it first.
    if (!/duplicate column/i.test(String(error))) throw error;
  }
}

async function prepareSchema(db: Database) {
  await db.batch([
    db.prepare("CREATE TABLE IF NOT EXISTS contexts (id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"),
    db.prepare("CREATE TABLE IF NOT EXISTS ideas (id INTEGER PRIMARY KEY AUTOINCREMENT, headline TEXT NOT NULL, why_matters TEXT NOT NULL, impact TEXT NOT NULL, finished_work TEXT NOT NULL, primary_action TEXT NOT NULL, external_action TEXT NOT NULL, score INTEGER NOT NULL, rise_reach INTEGER NOT NULL DEFAULT 0, rise_impact INTEGER NOT NULL DEFAULT 0, rise_strategic_fit INTEGER NOT NULL DEFAULT 0, rise_ease INTEGER NOT NULL DEFAULT 0, decision_estimate_ms INTEGER NOT NULL DEFAULT 0, decision_estimate_reason TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL DEFAULT 1, source_label TEXT NOT NULL, source_url TEXT NOT NULL, agent_name TEXT NOT NULL, preview_kind TEXT NOT NULL, preview_title TEXT NOT NULL, preview_body TEXT NOT NULL, preview_asset TEXT NOT NULL DEFAULT '', dedupe_key TEXT NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'new', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"),
    db.prepare("CREATE TABLE IF NOT EXISTS feedback (id INTEGER PRIMARY KEY AUTOINCREMENT, idea_id INTEGER NOT NULL, decision TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"),
    db.prepare("CREATE TABLE IF NOT EXISTS agent_jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, idea_id INTEGER NOT NULL, action TEXT NOT NULL, button_label TEXT NOT NULL, instruction TEXT NOT NULL DEFAULT '', user_feedback TEXT NOT NULL DEFAULT '', card_context TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued', result TEXT NOT NULL DEFAULT '', ticket_outcome TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"),
    db.prepare("CREATE TABLE IF NOT EXISTS card_attention (idea_id INTEGER NOT NULL, idea_version INTEGER NOT NULL, first_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, last_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, active_ms INTEGER NOT NULL DEFAULT 0, view_count INTEGER NOT NULL DEFAULT 0, decision_action TEXT, decision_label TEXT NOT NULL DEFAULT '', decision_source TEXT NOT NULL DEFAULT 'user', decided_at TEXT, wall_ms INTEGER, PRIMARY KEY (idea_id, idea_version))"),
    db.prepare("CREATE TABLE IF NOT EXISTS card_interactions (id INTEGER PRIMARY KEY AUTOINCREMENT, idea_id INTEGER NOT NULL, idea_version INTEGER NOT NULL, action TEXT NOT NULL, label TEXT NOT NULL DEFAULT '', active_ms INTEGER NOT NULL DEFAULT 0, wall_ms INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"),
    db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_ideas_dedupe_key ON ideas(dedupe_key)"),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_ideas_status_score ON ideas(status, score DESC)"),
    db.prepare("CREATE TABLE IF NOT EXISTS topics (id TEXT PRIMARY KEY, label TEXT NOT NULL, hint TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)"),
  ]);
  const columns = await db.prepare("PRAGMA table_info(ideas)").all<{ name: string }>();
  const names = new Set(columns.results.map((column: { name: string }) => column.name));
  if (!names.has("project")) {
    await addColumn(db, "ALTER TABLE ideas ADD COLUMN project TEXT NOT NULL DEFAULT ''");
  }
  if (!names.has("category")) {
    await addColumn(db, "ALTER TABLE ideas ADD COLUMN category TEXT NOT NULL DEFAULT ''");
  }
  if (!names.has("secondary_action")) {
    await addColumn(db, "ALTER TABLE ideas ADD COLUMN secondary_action TEXT NOT NULL DEFAULT 'See proof'");
  }
  if (!names.has("card_html")) {
    await addColumn(db, "ALTER TABLE ideas ADD COLUMN card_html TEXT NOT NULL DEFAULT ''");
  }
  if (!names.has("agent_context")) {
    await addColumn(db, "ALTER TABLE ideas ADD COLUMN agent_context TEXT NOT NULL DEFAULT '{}'");
  }
  if (!names.has("version")) {
    await addColumn(db, "ALTER TABLE ideas ADD COLUMN version INTEGER NOT NULL DEFAULT 1");
  }
  if (!names.has("decision_estimate_ms")) {
    await addColumn(db, "ALTER TABLE ideas ADD COLUMN decision_estimate_ms INTEGER NOT NULL DEFAULT 0");
  }
  if (!names.has("decision_estimate_reason")) {
    await addColumn(db, "ALTER TABLE ideas ADD COLUMN decision_estimate_reason TEXT NOT NULL DEFAULT ''");
  }
  const riseColumns = [
    ["rise_reach", "ALTER TABLE ideas ADD COLUMN rise_reach INTEGER NOT NULL DEFAULT 0"],
    ["rise_impact", "ALTER TABLE ideas ADD COLUMN rise_impact INTEGER NOT NULL DEFAULT 0"],
    ["rise_strategic_fit", "ALTER TABLE ideas ADD COLUMN rise_strategic_fit INTEGER NOT NULL DEFAULT 0"],
    ["rise_ease", "ALTER TABLE ideas ADD COLUMN rise_ease INTEGER NOT NULL DEFAULT 0"],
  ] as const;
  let addedRiseColumns = false;
  for (const [name, statement] of riseColumns) {
    if (names.has(name)) continue;
    await addColumn(db, statement);
    addedRiseColumns = true;
  }
  if (addedRiseColumns) {
    await db.prepare(`
      UPDATE ideas SET
        rise_reach = CAST(score / 4 AS INTEGER) + CASE WHEN score % 4 >= 1 THEN 1 ELSE 0 END,
        rise_impact = CAST(score / 4 AS INTEGER) + CASE WHEN score % 4 >= 2 THEN 1 ELSE 0 END,
        rise_strategic_fit = CAST(score / 4 AS INTEGER) + CASE WHEN score % 4 >= 3 THEN 1 ELSE 0 END,
        rise_ease = CAST(score / 4 AS INTEGER)
    `).run();
  }
  const attentionColumns = await db.prepare("PRAGMA table_info(card_attention)").all<{ name: string }>();
  const attentionNames = new Set(attentionColumns.results.map((column: { name: string }) => column.name));
  if (!attentionNames.has("decision_source")) {
    await addColumn(db, "ALTER TABLE card_attention ADD COLUMN decision_source TEXT NOT NULL DEFAULT 'user'");
  }
  const jobColumns = await db.prepare("PRAGMA table_info(agent_jobs)").all<{ name: string }>();
  const jobNames = new Set(jobColumns.results.map((column: { name: string }) => column.name));
  if (!jobNames.has("ticket_outcome")) {
    await addColumn(db, "ALTER TABLE agent_jobs ADD COLUMN ticket_outcome TEXT");
  }
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_agent_jobs_status_created ON agent_jobs(status, created_at)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_card_attention_decided ON card_attention(decided_at)").run();
  await db.prepare("CREATE INDEX IF NOT EXISTS idx_card_interactions_card ON card_interactions(idea_id, idea_version, id)").run();
  await db.prepare("PRAGMA optimize").run();
}

// A replacement card can set an idea back to New before the agent posts its
// terminal outcome. Reconcile from the latest explicit marker so completed,
// review, and blocked remain card states instead of agent-run states. Never
// revive a card the user already dismissed. Rows already in the right state are
// left alone, so an idle page does not keep writing to the disk.
async function reconcileCardStatus(db: Database) {
  await db.prepare(`
    WITH reconciled AS (
      SELECT ideas.id, CASE latest.ticket_outcome
        WHEN 'completed' THEN 'done'
        WHEN 'review' THEN 'new'
        WHEN 'blocked' THEN 'new'
      END AS status
      FROM ideas
      JOIN agent_jobs latest ON latest.id = (
        SELECT MAX(job.id) FROM agent_jobs job WHERE job.idea_id = ideas.id
      )
      WHERE ideas.status IN ('new', 'working', 'done')
    )
    UPDATE ideas SET status = reconciled.status
    FROM reconciled
    WHERE reconciled.id = ideas.id AND reconciled.status IS NOT NULL AND reconciled.status != ideas.status
  `).run();
}
