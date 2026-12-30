import type { Database as SqliteDatabase } from "bun:sqlite";

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

const initSql = `
CREATE TABLE projects (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  root_path     TEXT NOT NULL UNIQUE,
  base_branch   TEXT NOT NULL DEFAULT 'main',
  output_language TEXT NOT NULL DEFAULT 'en',
  agent_default TEXT NOT NULL DEFAULT 'builtin',
  model_default TEXT,
  budget_tokens INTEGER NOT NULL DEFAULT 200000,
  auto_approve  INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

CREATE TABLE artifacts (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind        TEXT NOT NULL CHECK (kind IN ('prd','stack','tasks','notes')),
  current_version INTEGER NOT NULL DEFAULT 1,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  UNIQUE (project_id, kind)
);

CREATE TABLE artifact_versions (
  id          TEXT PRIMARY KEY,
  artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  version     INTEGER NOT NULL,
  content     TEXT NOT NULL,
  source      TEXT NOT NULL CHECK (source IN ('model','user','import')),
  model       TEXT,
  prompt_hash TEXT,
  created_at  TEXT NOT NULL,
  UNIQUE (artifact_id, version)
);

CREATE TABLE tasks (
  id             TEXT PRIMARY KEY,
  project_id     TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title          TEXT NOT NULL,
  description    TEXT NOT NULL,
  acceptance     TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'backlog'
                 CHECK (status IN ('backlog','ready','running','review','changes','done','blocked','failed','cancelled')),
  priority       INTEGER NOT NULL DEFAULT 2,
  estimate_runs  INTEGER NOT NULL DEFAULT 1,
  requirement_ids TEXT NOT NULL DEFAULT '[]',
  files_hint     TEXT NOT NULL DEFAULT '[]',
  branch         TEXT,
  worktree_path  TEXT,
  base_sha       TEXT,
  stale          INTEGER NOT NULL DEFAULT 0,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);

CREATE TABLE task_dependencies (
  task_id       TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  depends_on_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  PRIMARY KEY (task_id, depends_on_id)
);

CREATE TABLE runs (
  id            TEXT PRIMARY KEY,
  task_id       TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  agent         TEXT NOT NULL,
  model         TEXT,
  status        TEXT NOT NULL CHECK (status IN ('queued','running','succeeded','failed','cancelled','interrupted')),
  attempt       INTEGER NOT NULL DEFAULT 1,
  parent_run_id TEXT REFERENCES runs(id),
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd      REAL NOT NULL DEFAULT 0,
  steps         INTEGER NOT NULL DEFAULT 0,
  exit_code     INTEGER,
  error         TEXT,
  started_at    TEXT,
  finished_at   TEXT,
  created_at    TEXT NOT NULL
);

CREATE TABLE run_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id     TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  seq        INTEGER NOT NULL,
  type       TEXT NOT NULL,
  payload    TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (run_id, seq)
);
CREATE INDEX idx_run_events_run ON run_events(run_id, seq);

CREATE TABLE tool_calls (
  id         TEXT PRIMARY KEY,
  run_id     TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  seq        INTEGER NOT NULL,
  tool       TEXT NOT NULL,
  input      TEXT NOT NULL,
  decision   TEXT NOT NULL CHECK (decision IN ('allow','deny','ask','auto')),
  reason     TEXT,
  output     TEXT,
  exit_code  INTEGER,
  duration_ms INTEGER,
  created_at TEXT NOT NULL
);

CREATE TABLE file_changes (
  id         TEXT PRIMARY KEY,
  run_id     TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
  path       TEXT NOT NULL,
  change     TEXT NOT NULL CHECK (change IN ('added','modified','deleted','renamed')),
  additions  INTEGER NOT NULL DEFAULT 0,
  deletions  INTEGER NOT NULL DEFAULT 0,
  approved   INTEGER,
  created_at TEXT NOT NULL
);

CREATE TABLE approvals (
  id          TEXT PRIMARY KEY,
  task_id     TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  run_id      TEXT NOT NULL REFERENCES runs(id),
  scope       TEXT NOT NULL,
  decision    TEXT NOT NULL CHECK (decision IN ('approved','rejected','partial')),
  notes       TEXT,
  merge_sha   TEXT,
  created_at  TEXT NOT NULL
);

CREATE TABLE previews (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id     TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  root_path   TEXT NOT NULL,
  command     TEXT NOT NULL,
  port        INTEGER NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('starting','ready','crashed','stopped')),
  pid         INTEGER,
  started_at  TEXT NOT NULL,
  stopped_at  TEXT
);

CREATE TABLE deployments (
  id           TEXT PRIMARY KEY,
  project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  provider     TEXT NOT NULL CHECK (provider IN ('vercel','netlify','cloudflare')),
  environment  TEXT NOT NULL DEFAULT 'production',
  branch       TEXT NOT NULL,
  commit_sha   TEXT NOT NULL,
  url          TEXT,
  provider_id  TEXT,
  status       TEXT NOT NULL CHECK (status IN ('queued','building','ready','failed','cancelled')),
  log_path     TEXT,
  created_at   TEXT NOT NULL,
  finished_at  TEXT
);

CREATE TABLE env_vars (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  key         TEXT NOT NULL,
  value_enc   TEXT NOT NULL,
  scope       TEXT NOT NULL DEFAULT 'deploy',
  provider    TEXT,
  environment TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  UNIQUE (project_id, key, scope, provider, environment)
);

CREATE TABLE agent_profiles (
  id          TEXT PRIMARY KEY,
  name        TEXT NOT NULL UNIQUE,
  kind        TEXT NOT NULL CHECK (kind IN ('builtin','external')),
  adapter     TEXT,
  command     TEXT,
  args        TEXT,
  available   INTEGER NOT NULL DEFAULT 0,
  version     TEXT,
  checked_at  TEXT
);

CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE usage_daily (
  day           TEXT PRIMARY KEY,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd      REAL NOT NULL DEFAULT 0,
  runs          INTEGER NOT NULL DEFAULT 0
);
`;

const workspaceAuditSql = `
CREATE TABLE audit_events (
  id         TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  task_id    TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  type       TEXT NOT NULL,
  payload    TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_audit_events_project ON audit_events(project_id, created_at);
CREATE INDEX idx_audit_events_task ON audit_events(task_id, created_at);

CREATE TABLE approvals_new (
  id          TEXT PRIMARY KEY,
  task_id     TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  run_id      TEXT REFERENCES runs(id),
  scope       TEXT NOT NULL,
  decision    TEXT NOT NULL CHECK (decision IN ('approved','rejected','partial')),
  notes       TEXT,
  merge_sha   TEXT,
  created_at  TEXT NOT NULL
);
INSERT INTO approvals_new (id, task_id, run_id, scope, decision, notes, merge_sha, created_at)
  SELECT id, task_id, run_id, scope, decision, notes, merge_sha, created_at FROM approvals;
DROP TABLE approvals;
ALTER TABLE approvals_new RENAME TO approvals;
`;

// §21.5: a rollback records a NEW deployments row pointing at the one it
// rolled back from. ekatools never deletes a deployment.
const deploymentsRollbackOfSql = `
ALTER TABLE deployments ADD COLUMN rollback_of TEXT;
`;

// §13.4: runs keep a compacted summary after old events are pruned, and a
// pinned run is never compacted.
const runsRetentionSql = `
ALTER TABLE runs ADD COLUMN summary TEXT;
ALTER TABLE runs ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
`;

const chatSql = `
CREATE TABLE chat_sessions (
  id         TEXT PRIMARY KEY,
  project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_chat_sessions_project ON chat_sessions(project_id, updated_at DESC);
CREATE INDEX idx_chat_sessions_updated ON chat_sessions(updated_at DESC);

CREATE TABLE chat_messages (
  id         TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  role       TEXT NOT NULL CHECK (role IN ('user','assistant')),
  content    TEXT NOT NULL,
  thinking   TEXT,
  status     TEXT NOT NULL CHECK (status IN ('streaming','complete','error','cancelled')),
  usage_json TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_chat_messages_session ON chat_messages(session_id, created_at);

CREATE TABLE chat_tool_calls (
  id           TEXT PRIMARY KEY,
  session_id   TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  message_id   TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  tool_name    TEXT NOT NULL CHECK (tool_name IN ('read_file','list_dir','search_files','write_file','edit_file','run_command')),
  input_json   TEXT NOT NULL,
  scope        TEXT NOT NULL CHECK (scope IN ('inside_project','outside_project')),
  risk_warning TEXT,
  decision     TEXT NOT NULL CHECK (decision IN ('pending','approved','denied')),
  status       TEXT NOT NULL CHECK (status IN ('pending','approved','running','succeeded','failed','denied','cancelled')),
  result_text  TEXT,
  error_text   TEXT,
  created_at   TEXT NOT NULL,
  decided_at   TEXT,
  finished_at  TEXT
);
CREATE INDEX idx_chat_tool_calls_session ON chat_tool_calls(session_id, created_at);
CREATE INDEX idx_chat_tool_calls_message ON chat_tool_calls(message_id, created_at);
`;

const runsQueueAndContinuousStateSql = `
ALTER TABLE runs ADD COLUMN queue_source TEXT NOT NULL DEFAULT 'manual'
  CHECK (queue_source IN ('manual','continuous'));
ALTER TABLE runs ADD COLUMN cancel_reason TEXT
  CHECK (cancel_reason IN ('user','continuous_stop'));
ALTER TABLE runs ADD COLUMN budget_tokens INTEGER;

CREATE TABLE continuous_state (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  paused     INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
`;

const projectArchiveSql = `
ALTER TABLE projects ADD COLUMN archived_at TEXT;
`;

const chatArchiveSql = `
ALTER TABLE chat_sessions ADD COLUMN archived_at TEXT;
`;

const analyticsSql = `
CREATE TABLE analytics_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  type       TEXT NOT NULL,
  payload    TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_analytics_events_created ON analytics_events(created_at);
CREATE INDEX idx_analytics_events_type ON analytics_events(type);
`;

const expandedChatToolsSql = `
CREATE TABLE chat_tool_calls_new (
  id           TEXT PRIMARY KEY,
  session_id   TEXT NOT NULL REFERENCES chat_sessions(id) ON DELETE CASCADE,
  message_id   TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  tool_name    TEXT NOT NULL CHECK (tool_name IN ('read_file','list_dir','search_files','write_file','edit_file','run_command','git_diff','git_log','project_summary','read_artifact','task_details')),
  input_json   TEXT NOT NULL,
  scope        TEXT NOT NULL CHECK (scope IN ('inside_project','outside_project')),
  risk_warning TEXT,
  decision     TEXT NOT NULL CHECK (decision IN ('pending','approved','denied')),
  status       TEXT NOT NULL CHECK (status IN ('pending','approved','running','succeeded','failed','denied','cancelled')),
  result_text  TEXT,
  error_text   TEXT,
  created_at   TEXT NOT NULL,
  decided_at   TEXT,
  finished_at  TEXT
);
INSERT INTO chat_tool_calls_new (
  id, session_id, message_id, tool_name, input_json, scope, risk_warning,
  decision, status, result_text, error_text, created_at, decided_at, finished_at
)
SELECT
  id, session_id, message_id, tool_name, input_json, scope, risk_warning,
  decision, status, result_text, error_text, created_at, decided_at, finished_at
FROM chat_tool_calls;
DROP TABLE chat_tool_calls;
ALTER TABLE chat_tool_calls_new RENAME TO chat_tool_calls;
CREATE INDEX idx_chat_tool_calls_session ON chat_tool_calls(session_id, created_at);
CREATE INDEX idx_chat_tool_calls_message ON chat_tool_calls(message_id, created_at);
`;

const planningSessionsSql = `
CREATE TABLE planning_sessions (
  id            TEXT PRIMARY KEY,
  project_id    TEXT NOT NULL UNIQUE REFERENCES projects(id) ON DELETE CASCADE,
  messages      TEXT NOT NULL DEFAULT '[]',
  prompt_draft  TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
`;

const deploymentsCustomProvidersSql = `
CREATE TABLE deployments_new (
  id           TEXT PRIMARY KEY,
  project_id   TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  provider     TEXT NOT NULL,
  environment  TEXT NOT NULL DEFAULT 'production',
  branch       TEXT NOT NULL,
  commit_sha   TEXT NOT NULL,
  url          TEXT,
  provider_id  TEXT,
  status       TEXT NOT NULL CHECK (status IN ('queued','building','ready','failed','cancelled')),
  log_path     TEXT,
  rollback_of  TEXT,
  created_at   TEXT NOT NULL,
  finished_at  TEXT
);
INSERT INTO deployments_new (
  id, project_id, provider, environment, branch, commit_sha, url, provider_id,
  status, log_path, rollback_of, created_at, finished_at
)
SELECT
  id, project_id, provider, environment, branch, commit_sha, url, provider_id,
  status, log_path, rollback_of, created_at, finished_at
FROM deployments;
DROP TABLE deployments;
ALTER TABLE deployments_new RENAME TO deployments;
`;

export const migrations: Migration[] = [
  { version: 1, name: "init", sql: initSql },
  { version: 2, name: "workspace_audit", sql: workspaceAuditSql },
  { version: 3, name: "deployments_rollback_of", sql: deploymentsRollbackOfSql },
  { version: 4, name: "runs_retention", sql: runsRetentionSql },
  { version: 5, name: "chat", sql: chatSql },
  { version: 6, name: "runs_queue_and_continuous_state", sql: runsQueueAndContinuousStateSql },
  { version: 7, name: "project_archive", sql: projectArchiveSql },
  { version: 8, name: "chat_archive", sql: chatArchiveSql },
  { version: 9, name: "local_analytics", sql: analyticsSql },
  { version: 10, name: "expanded_chat_tools", sql: expandedChatToolsSql },
  { version: 11, name: "planning_sessions", sql: planningSessionsSql },
  { version: 12, name: "deployments_custom_providers", sql: deploymentsCustomProvidersSql },
];

function readSchemaVersion(raw: SqliteDatabase): number {
  const row = raw.query("SELECT value FROM settings WHERE key = 'schema_version'").get() as {
    value: string;
  } | null;
  if (!row) return 0;
  const parsed = Number.parseInt(row.value, 10);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function runMigrations(
  raw: SqliteDatabase,
  list: Migration[] = migrations,
): { applied: number[]; currentVersion: number } {
  raw.exec(
    "CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL)",
  );

  let currentVersion = readSchemaVersion(raw);
  const applied: number[] = [];
  const ordered = [...list].sort((left, right) => left.version - right.version);

  for (const migration of ordered) {
    if (migration.version <= currentVersion) continue;

    raw.exec("BEGIN");
    try {
      raw.exec(migration.sql);
      raw
        .query(
          "INSERT INTO settings (key, value, updated_at) VALUES ('schema_version', ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        )
        .run(String(migration.version), new Date().toISOString());
      raw.exec("COMMIT");
    } catch (error) {
      raw.exec("ROLLBACK");
      throw error;
    }

    applied.push(migration.version);
    currentVersion = migration.version;
  }

  return { applied, currentVersion: readSchemaVersion(raw) };
}
