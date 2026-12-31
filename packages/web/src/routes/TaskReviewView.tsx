import type {
  ApproveTaskResponse,
  AuditEventDto,
  DiffFile,
  DiffHunk,
  MergeStrategy,
  RejectTaskResponse,
  RequestChangesResponse,
  ReviewCommentDto,
  TaskDiff,
  TaskDto,
} from "@ekatools/shared";
import { useState } from "react";
import { AdapterPicker } from "../components/AdapterPicker";
import { ErrorBanner } from "../components/ErrorBanner";
import { Icon } from "../components/Icon";
import { IsolationWarningDialog } from "../components/IsolationWarningDialog";
import { shouldShowIsolationWarning } from "../lib/adapters";
import { ApiError, getSessionToken } from "../lib/api";
import {
  useAdapterAck,
  useAdapters,
  useApproveTask,
  useCreateTaskComment,
  useDeleteTaskComment,
  useRejectTask,
  useRequestChanges,
  useRerunTaskMutation,
  useStartRun,
  useStartTask,
  useTaskAudit,
  useTaskComments,
  useTaskDiff,
  useTasks,
  useUpdateTaskComment,
} from "../lib/queries";
import {
  buildInitialSelections,
  type DiffViewMode,
  decisionsFromSelections,
  filterDiffFiles,
  formatDiffStat,
  mergeStrategyLabel,
  reviewCommentCounts,
  type Selections,
  splitHunkLineColumns,
  splitHunkLines,
  toggleFile,
  toggleHunk,
} from "../lib/review";
import { canRerunTask, rerunRunPath } from "../lib/task-rerun";

export interface TaskReviewViewProps {
  projectId: string;
  taskId: string;
  onNavigate: (path: string) => void;
}

const STRATEGIES: MergeStrategy[] = ["squash", "merge", "rebase", "patch-only"];

function statusStyle(status: TaskDto["status"]): string {
  switch (status) {
    case "done":
      return "border-status-ok-border bg-status-ok-bg text-status-ok-text";
    case "review":
    case "changes":
      return "border-status-warn-border bg-status-warn-bg text-status-warn-text";
    case "cancelled":
    case "failed":
      return "border-status-danger-border bg-status-danger-bg text-status-danger-text";
    default:
      return "border-status-info-border bg-status-info-bg text-status-info-text";
  }
}

interface ConflictDetails {
  reason?: unknown;
  conflictingFiles?: unknown;
  rejected?: unknown;
}

function conflictParts(error: unknown): { files: string[]; reason: string | null } {
  if (!(error instanceof ApiError)) return { files: [], reason: null };
  const details = error.details as ConflictDetails | undefined;
  const rawFiles = details?.conflictingFiles;
  const files = Array.isArray(rawFiles)
    ? rawFiles.filter((file): file is string => typeof file === "string")
    : [];
  const reason = typeof details?.reason === "string" ? details.reason : null;
  return { files, reason };
}

function AuditList({ taskId }: { taskId: string }) {
  const audit = useTaskAudit(taskId);
  if (audit.error) {
    return <ErrorBanner error={audit.error} title="Could not load audit" />;
  }
  const events: AuditEventDto[] = audit.data?.events ?? [];
  return (
    <section className="eka-card p-5">
      <p className="eka-kicker">Audit trail</p>
      {audit.isLoading ? (
        <p className="mt-2 text-xs text-muted">Loading audit…</p>
      ) : events.length === 0 ? (
        <p className="mt-2 text-xs text-muted">No audit events yet.</p>
      ) : (
        <ol className="mt-2 space-y-1.5">
          {events.map((event) => (
            <li key={event.id} className="flex flex-wrap gap-2 text-[11px] leading-relaxed">
              <span className="font-mono text-muted">{event.createdAt}</span>
              <span className="font-mono font-semibold">{event.type}</span>
              <span className="min-w-0 break-all font-mono text-muted">
                {JSON.stringify(event.payload)}
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function HunkLines({ lines, wrap = false }: { lines: readonly string[]; wrap?: boolean }) {
  const seen = new Map<string, number>();
  const keyed = splitHunkLines(lines).map((entry) => {
    const occurrence = (seen.get(entry.kind) ?? 0) + 1;
    seen.set(entry.kind, occurrence);
    return { ...entry, key: `${entry.kind}-${occurrence}` };
  });
  return (
    <pre
      className={`${wrap ? "whitespace-pre-wrap break-all" : "overflow-x-auto"} px-2 py-1 font-mono text-[11px] leading-relaxed`}
    >
      {keyed.map((entry) => (
        <span
          key={entry.key}
          className={
            entry.kind === "add"
              ? "block bg-status-ok-bg text-status-ok-text"
              : entry.kind === "del"
                ? "block bg-status-danger-bg text-status-danger-text"
                : "block text-muted"
          }
        >
          {entry.line.length > 0 ? entry.line : " "}
        </span>
      ))}
    </pre>
  );
}

function splitCellClass(kind: "add" | "del" | "context"): string {
  if (kind === "add") return "bg-status-ok-bg text-status-ok-text";
  if (kind === "del") return "bg-status-danger-bg text-status-danger-text";
  return "text-muted";
}

function SplitHunkLines({ hunk, wrap = false }: { hunk: DiffHunk; wrap?: boolean }) {
  const rows = splitHunkLineColumns(hunk);
  return (
    <div className={`${wrap ? "" : "overflow-x-auto"} font-mono text-[11px] leading-relaxed`}>
      {rows.map((row) => (
        <div
          key={`split-${hunk.id}-${row.left?.lineNumber ?? "l"}-${row.right?.lineNumber ?? "r"}-${row.left?.text ?? ""}-${row.right?.text ?? ""}`}
          className="grid grid-cols-2 divide-x divide-line border-b border-line/50 last:border-b-0"
        >
          {[row.left, row.right].map((cell, side) => (
            <div
              key={side === 0 ? "left" : "right"}
              className={`flex min-w-0 gap-1 px-1 ${cell ? splitCellClass(cell.kind) : "text-muted"}`}
            >
              <span className="w-7 shrink-0 select-none text-right opacity-60">
                {cell?.lineNumber ?? ""}
              </span>
              <span className={wrap ? "whitespace-pre-wrap break-all" : "whitespace-pre"}>
                {cell ? (cell.text.length > 0 ? cell.text : " ") : ""}
              </span>
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

function CommentItem({
  comment,
  onResolve,
  onDelete,
}: {
  comment: ReviewCommentDto;
  onResolve: () => void;
  onDelete: () => void;
}) {
  return (
    <div className="flex items-start justify-between gap-2 border-t border-line px-2 py-1.5 text-[11px]">
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-1.5 font-mono text-muted">
          <span>{comment.author}</span>
          {comment.line !== null ? <span>line {comment.line}</span> : null}
          {comment.resolved ? (
            <span className="rounded bg-status-ok-bg px-1 text-status-ok-text">resolved</span>
          ) : null}
          {comment.stale ? (
            <span className="rounded bg-status-warn-bg px-1 text-status-warn-text">stale</span>
          ) : null}
        </p>
        <p className="mt-0.5 break-words text-ink">{comment.body}</p>
      </div>
      <div className="flex shrink-0 gap-1">
        {!comment.resolved ? (
          <button
            type="button"
            onClick={onResolve}
            className="eka-button eka-button-quiet px-2 py-1 text-[11px]"
          >
            Resolve
          </button>
        ) : null}
        <button
          type="button"
          onClick={onDelete}
          className="eka-button eka-button-quiet px-2 py-1 text-[11px]"
        >
          Delete
        </button>
      </div>
    </div>
  );
}

function DiffFileSection({
  file,
  selected,
  mode,
  wrap,
  comments,
  onToggleFile,
  onToggleHunk,
  onAddComment,
  onResolveComment,
  onDeleteComment,
}: {
  file: DiffFile;
  selected: string[];
  mode: DiffViewMode;
  wrap: boolean;
  comments: ReviewCommentDto[];
  onToggleFile: () => void;
  onToggleHunk: (hunkId: string) => void;
  onAddComment: (body: string, hunkId: string | null, line: number | null) => Promise<void>;
  onResolveComment: (commentId: string) => void;
  onDeleteComment: (commentId: string) => void;
}) {
  const binary = file.binary || file.hunks.length === 0;
  const [draft, setDraft] = useState("");
  const [draftHunk, setDraftHunk] = useState("");
  const [draftLine, setDraftLine] = useState("");
  const [commentError, setCommentError] = useState<string | null>(null);
  const fileComments = comments.filter((comment) => comment.hunkId === null);
  const submitComment = async () => {
    const body = draft.trim();
    if (body.length === 0) return;
    setCommentError(null);
    const lineText = draftLine.trim();
    const line = lineText.length > 0 ? Number.parseInt(lineText, 10) : null;
    if (line !== null && (!Number.isInteger(line) || line < 0)) {
      setCommentError("Line must be a non-negative integer.");
      return;
    }
    try {
      await onAddComment(body, draftHunk.length > 0 ? draftHunk : null, line);
      setDraft("");
      setDraftLine("");
    } catch (error) {
      setCommentError(error instanceof Error ? error.message : "Could not save comment");
    }
  };
  return (
    <section className="eka-card p-4">
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          checked={selected.length > 0}
          onChange={onToggleFile}
          className="mt-0.5 accent-[var(--eka-accent)]"
          aria-label={`Approve all of ${file.path}`}
        />
        <span className="min-w-0">
          <span className="block break-all font-mono text-xs font-medium text-ink">
            {file.path}
          </span>
          <span className="mt-0.5 block font-mono text-[11px] text-muted">
            {file.change}
            {file.oldPath ? ` (from ${file.oldPath})` : ""} · {formatDiffStat(file)}
            {binary ? " · binary" : ""}
          </span>
        </span>
      </label>
      {file.hunks.map((hunk) => {
        const hunkSelected = selected.includes(hunk.id);
        const hunkComments = comments.filter((comment) => comment.hunkId === hunk.id);
        return (
          <div
            key={hunk.id}
            className="mt-2 overflow-hidden rounded-xl border border-line bg-canvas"
          >
            <label className="flex items-center gap-2 border-b border-line px-2 py-1.5">
              <input
                type="checkbox"
                checked={hunkSelected}
                onChange={() => onToggleHunk(hunk.id)}
                className="accent-[var(--eka-accent)]"
                aria-label={`Approve hunk ${hunk.id} of ${file.path}`}
              />
              <span className="min-w-0 break-all font-mono text-[11px] text-muted">
                {hunk.header} · {hunk.id}
              </span>
            </label>
            {mode === "split" ? (
              <SplitHunkLines hunk={hunk} wrap={wrap} />
            ) : (
              <HunkLines lines={hunk.lines} wrap={wrap} />
            )}
            {hunkComments.map((comment) => (
              <CommentItem
                key={comment.id}
                comment={comment}
                onResolve={() => onResolveComment(comment.id)}
                onDelete={() => onDeleteComment(comment.id)}
              />
            ))}
          </div>
        );
      })}
      {fileComments.map((comment) => (
        <div
          key={comment.id}
          className="mt-2 overflow-hidden rounded-xl border border-line bg-canvas"
        >
          <CommentItem
            comment={comment}
            onResolve={() => onResolveComment(comment.id)}
            onDelete={() => onDeleteComment(comment.id)}
          />
        </div>
      ))}
      <div className="mt-3 space-y-2 rounded-xl border border-line bg-canvas p-2.5">
        <p className="eka-kicker">Add inline comment</p>
        <div className="flex flex-wrap gap-2">
          <select
            value={draftHunk}
            onChange={(event) => setDraftHunk(event.target.value)}
            className="eka-select font-mono text-[11px]"
            aria-label={`Hunk for comment on ${file.path}`}
          >
            <option value="">Whole file</option>
            {file.hunks.map((hunk) => (
              <option key={hunk.id} value={hunk.id}>
                {hunk.id}
              </option>
            ))}
          </select>
          <input
            value={draftLine}
            onChange={(event) => setDraftLine(event.target.value)}
            placeholder="Line (optional)"
            inputMode="numeric"
            className="eka-input w-32 font-mono text-[11px]"
            aria-label={`Line number for comment on ${file.path}`}
          />
        </div>
        <textarea
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          rows={2}
          placeholder="Leave a saved review comment…"
          className="eka-textarea text-xs"
          aria-label={`Comment on ${file.path}`}
        />
        {commentError ? (
          <p className="text-[11px] text-status-danger-text">{commentError}</p>
        ) : null}
        <button
          type="button"
          onClick={() => void submitComment()}
          disabled={draft.trim().length === 0}
          className="eka-button eka-button-secondary"
        >
          Save comment
        </button>
      </div>
    </section>
  );
}

export function TaskReviewView({ projectId, taskId, onNavigate }: TaskReviewViewProps) {
  const tokenPresent = getSessionToken() !== null;
  const startTask = useStartTask(projectId);
  const approveTask = useApproveTask(projectId);
  const rejectTask = useRejectTask(projectId);
  const requestChanges = useRequestChanges(projectId);

  const [strategy, setStrategy] = useState<MergeStrategy>("squash");
  const [selections, setSelections] = useState<Selections>({});
  const [selectionsReady, setSelectionsReady] = useState(false);
  const [message, setMessage] = useState("");
  const [createPullRequest, setCreatePullRequest] = useState(false);
  const [notes, setNotes] = useState("");
  const [confirmingReject, setConfirmingReject] = useState(false);
  const [agentId, setAgentId] = useState<string | null>(null);
  const [confirmingRun, setConfirmingRun] = useState(false);
  const [, setRunStarted] = useState<string | null>(null);
  const adapters = useAdapters();
  const adapterAck = useAdapterAck(projectId);
  const startRun = useStartRun(projectId);
  const rerun = useRerunTaskMutation(projectId);
  const [approved, setApproved] = useState<ApproveTaskResponse | null>(null);
  const [rejected, setRejected] = useState<RejectTaskResponse | null>(null);
  const [requested, setRequested] = useState<RequestChangesResponse | null>(null);

  const started = startTask.data;
  const tasks = useTasks(projectId);
  const task: TaskDto | null =
    started?.task ?? tasks.data?.tasks.find((candidate) => candidate.id === taskId) ?? null;
  const hasWorktree = Boolean(task?.worktreePath);
  const diff = useTaskDiff(taskId, hasWorktree);
  const diffData: TaskDiff | undefined = diff.data;
  const [diffMode, setDiffMode] = useState<DiffViewMode>("unified");
  const [filter, setFilter] = useState("");
  const [wrap, setWrap] = useState(false);
  const commentsQuery = useTaskComments(taskId, hasWorktree);
  const createComment = useCreateTaskComment(taskId);
  const updateComment = useUpdateTaskComment(taskId);
  const deleteComment = useDeleteTaskComment(taskId);
  const comments = commentsQuery.data?.comments ?? [];
  const commentCounts = reviewCommentCounts(comments);
  const visibleFiles = diffData ? filterDiffFiles(diffData, filter) : [];

  const effectiveSelections: Selections =
    diffData && !selectionsReady ? buildInitialSelections(diffData) : selections;

  const updateSelections = (next: Selections) => {
    setSelections(next);
    setSelectionsReady(true);
  };

  const decisions = diffData ? decisionsFromSelections(diffData, effectiveSelections) : [];
  const approvedCount = decisions.filter(
    (decision) => decision.hunks === "all" || decision.hunks.length > 0,
  ).length;
  const isPartial = diffData ? approvedCount < diffData.files.length : false;

  const start = async () => {
    setApproved(null);
    setRejected(null);
    setRequested(null);
    try {
      await startTask.mutateAsync({ taskId });
    } catch {
      // Rendered through ErrorBanner.
    }
  };

  const startRunWithAgent = async () => {
    setApproved(null);
    setRejected(null);
    setRequested(null);
    setConfirmingRun(false);
    try {
      if (agentId !== null) {
        await adapterAck.mutateAsync({ projectId, acknowledged: true });
      }
      const result = await startRun.mutateAsync({
        taskId,
        request: agentId !== null ? { agent: agentId } : {},
      });
      setRunStarted(result.runId);
      onNavigate(`/p/${projectId}/tasks/${taskId}/run/${result.runId}`);
    } catch {
      // Rendered through ErrorBanner.
    }
  };

  const onRunAgent = () => {
    if (shouldShowIsolationWarning(adapterAck.data?.ok, agentId)) {
      setConfirmingRun(true);
      return;
    }
    void startRunWithAgent();
  };

  const rerunTask = async () => {
    setApproved(null);
    setRejected(null);
    setRequested(null);
    try {
      const result = await rerun.mutateAsync(taskId);
      onNavigate(rerunRunPath(projectId, taskId, result.runId));
    } catch {
      // Rendered through ErrorBanner.
    }
  };

  const approve = async () => {
    setApproved(null);
    setRejected(null);
    setRequested(null);
    try {
      const result = await approveTask.mutateAsync({
        taskId,
        request: {
          decisions,
          mergeStrategy: strategy,
          ...(message.trim().length > 0 ? { message: message.trim() } : {}),
          ...(createPullRequest && !isPartial ? { createPullRequest: true } : {}),
        },
      });
      setApproved(result);
    } catch {
      // Rendered through ErrorBanner.
    }
  };

  const reject = async () => {
    setApproved(null);
    setRejected(null);
    setRequested(null);
    try {
      const result = await rejectTask.mutateAsync({ taskId, request: {} });
      setRejected(result);
      setConfirmingReject(false);
    } catch {
      // Rendered through ErrorBanner.
    }
  };

  const requestChangesNow = async () => {
    setApproved(null);
    setRejected(null);
    setRequested(null);
    const trimmed = notes.trim();
    if (trimmed.length === 0) return;
    try {
      const result = await requestChanges.mutateAsync({
        taskId,
        request: { notes: [trimmed] },
      });
      setRequested(result);
      setNotes("");
    } catch {
      // Rendered through ErrorBanner.
    }
  };

  const addComment = async (
    filePath: string,
    body: string,
    hunkId: string | null,
    line: number | null,
  ) => {
    await createComment.mutateAsync({
      request: {
        filePath,
        body,
        ...(hunkId !== null ? { hunkId } : {}),
        ...(line !== null ? { line } : {}),
      },
    });
  };

  const resolveComment = (commentId: string) => {
    void updateComment.mutateAsync({ commentId, request: { resolved: true } });
  };

  const removeComment = (commentId: string) => {
    void deleteComment.mutateAsync(commentId);
  };

  if (!tokenPresent) {
    return (
      <section className="eka-card mx-auto max-w-2xl p-6">
        <p className="eka-kicker">Session required</p>
        <h1 className="mt-2 font-display text-2xl font-medium text-ink">
          Open this studio via <code>eka open</code>
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          The review view needs the session token printed by the CLI.
        </p>
      </section>
    );
  }

  const approvalError = approveTask.error ?? rejectTask.error ?? requestChanges.error ?? null;
  const conflict = conflictParts(approvalError);

  return (
    <div className="eka-reveal space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <button
            type="button"
            onClick={() => onNavigate(`/p/${projectId}/board`)}
            className="eka-button eka-button-quiet -ml-2.5"
          >
            <Icon name="arrow-left" size={15} />
            Task board
          </button>
          <p className="eka-kicker mt-3">Review task</p>
          <h1 className="mt-1 font-display text-3xl font-medium text-ink">
            {task ? `${task.id} · ${task.title}` : taskId}
          </h1>
          {task ? (
            <p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted">
              <span className={`eka-status-badge ${statusStyle(task.status)}`}>{task.status}</span>
              {task.branch ? <span className="font-mono">{task.branch}</span> : null}
              {task.worktreePath ? (
                <span className="break-all font-mono">worktree {task.worktreePath}</span>
              ) : (
                <span>no worktree yet</span>
              )}
            </p>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => onNavigate(`/p/${projectId}/board`)}
            className="eka-button eka-button-secondary"
          >
            Board
          </button>
          <button
            type="button"
            onClick={() => onNavigate(`/p/${projectId}/plan`)}
            className="eka-button eka-button-secondary"
          >
            Plan
          </button>
          <button
            type="button"
            onClick={() => onNavigate(`/p/${projectId}/tasks/${taskId}/preview`)}
            className="eka-button eka-button-secondary"
          >
            Preview
          </button>
          {task && canRerunTask({ status: task.status }) ? (
            <button
              type="button"
              onClick={() => void rerunTask()}
              disabled={rerun.isPending}
              className="eka-button eka-button-primary"
            >
              <Icon name="refresh" size={14} />
              {rerun.isPending ? "Rerunning…" : "Rerun task"}
            </button>
          ) : null}
          <button
            type="button"
            onClick={onRunAgent}
            disabled={startRun.isPending || adapterAck.isPending}
            className="eka-button eka-button-primary"
          >
            {startRun.isPending || adapterAck.isPending ? "Starting…" : "Run agent"}
          </button>
        </div>
      </header>

      {startTask.error ? (
        <ErrorBanner error={startTask.error} title="Could not start task" />
      ) : null}
      {approvalError ? <ErrorBanner error={approvalError} title="Action failed" /> : null}
      {rerun.error ? <ErrorBanner error={rerun.error} title="Could not rerun task" /> : null}
      {diff.error && !diff.isLoading ? (
        <ErrorBanner error={diff.error} title="Could not load diff" />
      ) : null}
      {commentsQuery.error ? (
        <ErrorBanner error={commentsQuery.error} title="Could not load review comments" />
      ) : null}

      {approved ? (
        <section
          role="status"
          className="rounded-xl border border-status-ok-border bg-status-ok-bg px-3 py-2.5 text-status-ok-text"
        >
          <p className="font-mono text-[11px] font-semibold">
            Approval recorded · {approved.strategy}
          </p>
          <p className="mt-1 text-sm font-medium">
            {approved.alreadyApproved ? "Already approved." : "Approved."} Merge SHA:{" "}
            <span className="font-mono">{approved.mergeSha ?? "(none)"}</span>
          </p>
          {approved.pullRequest ? (
            <p className="mt-1 text-xs">
              {approved.pullRequest.alreadyExisted ? "Existing pull request" : "Pull request"} #
              {approved.pullRequest.number}:{" "}
              <a
                href={approved.pullRequest.url}
                target="_blank"
                rel="noreferrer"
                className="font-mono underline"
              >
                {approved.pullRequest.url}
              </a>
            </p>
          ) : null}
          {approved.rejected.length > 0 ? (
            <p className="mt-1 text-xs">
              Rejected files: <span className="font-mono">{approved.rejected.join(", ")}</span>
            </p>
          ) : null}
          {approved.patchPath ? (
            <p className="mt-1 text-xs">
              Patch written to <span className="font-mono">{approved.patchPath}</span>
            </p>
          ) : null}
        </section>
      ) : null}

      {rejected ? (
        <section
          role="status"
          className="rounded-xl border border-status-warn-border bg-status-warn-bg px-3 py-2.5 text-status-warn-text"
        >
          <p className="font-mono text-[11px] font-semibold">Task rejected</p>
          <p className="mt-1 text-sm font-medium">
            Status {rejected.status}. Worktree removed: {String(rejected.worktreeRemoved)}. Branch
            deleted: {String(rejected.branchDeleted)}.
          </p>
        </section>
      ) : null}

      {requested ? (
        <section
          role="status"
          className="rounded-xl border border-status-info-border bg-status-info-bg px-3 py-2.5 text-status-info-text"
        >
          <p className="font-mono text-[11px] font-semibold">
            Changes requested · iteration {requested.iteration}
          </p>
          <p className="mt-1 text-sm font-medium">Notes stored. Task status: {requested.status}.</p>
        </section>
      ) : null}

      {conflict.files.length > 0 || conflict.reason ? (
        <section className="rounded-xl border border-status-danger-border bg-status-danger-bg px-3 py-2.5 text-status-danger-text">
          <p className="font-mono text-[11px] font-semibold">
            Conflict · {conflict.reason ?? "unknown"}
          </p>
          {conflict.files.length > 0 ? (
            <ul className="mt-1 list-disc pl-4 font-mono text-[11px]">
              {conflict.files.map((file) => (
                <li key={file}>{file}</li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      {tasks.error ? <ErrorBanner error={tasks.error} title="Could not load tasks" /> : null}

      {!hasWorktree ? (
        <section className="eka-card p-5">
          <p className="eka-kicker">Worktree</p>
          <h2 className="mt-1 font-display text-xl font-medium text-ink">
            Start a worktree for this task
          </h2>
          <p className="mt-1.5 max-w-2xl text-sm leading-relaxed text-muted">
            A task worktree isolates the work from the target checkout. Diff review becomes
            available after the worktree exists.
          </p>
          <button
            type="button"
            onClick={() => void start()}
            disabled={startTask.isPending}
            className="eka-button eka-button-primary mt-4"
          >
            {startTask.isPending ? "Starting…" : "Start worktree"}
          </button>
        </section>
      ) : null}

      {started?.warnings.length ? (
        <section className="rounded-xl border border-status-stale-border bg-status-stale-bg px-3.5 py-2.5 text-status-stale-text">
          <p className="font-mono text-[11px] font-semibold">Warnings</p>
          <ul className="mt-1 list-disc pl-4 text-xs">
            {started.warnings.map((warning) => (
              <li key={warning}>{warning}</li>
            ))}
          </ul>
        </section>
      ) : null}

      {diff.isLoading ? <p className="text-sm text-muted">Loading diff…</p> : null}

      {diffData && hasWorktree && task ? (
        <>
          <section className="eka-card flex flex-wrap items-end justify-between gap-3 p-4">
            <div>
              <p className="eka-kicker">Diff</p>
              <p className="mt-1 font-mono text-xs text-muted">
                {diffData.branch} → {diffData.targetBranch} · {formatDiffStat(diffData)}
                {diffData.targetMoved ? " · target moved since base" : ""}
              </p>
            </div>
            <div className="flex flex-wrap items-end gap-2">
              <AdapterPicker
                adapters={adapters.data?.adapters ?? []}
                value={agentId}
                onChange={setAgentId}
              />
              <label className="block">
                <span className="eka-label">Strategy</span>
                <select
                  value={strategy}
                  onChange={(event) => setStrategy(event.target.value as MergeStrategy)}
                  className="eka-select mt-1 font-mono text-xs"
                >
                  {STRATEGIES.map((option) => (
                    <option key={option} value={option}>
                      {option} · {mergeStrategyLabel(option)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="eka-label">Commit message (optional)</span>
                <input
                  value={message}
                  onChange={(event) => setMessage(event.target.value)}
                  placeholder={`feat: ${task.id} ${task.title}`}
                  className="eka-input mt-1 w-72 text-sm"
                />
              </label>
            </div>
          </section>

          <section className="eka-card flex flex-wrap items-end gap-3 p-4">
            <label className="block">
              <span className="eka-label">Diff view</span>
              <select
                value={diffMode}
                onChange={(event) => setDiffMode(event.target.value as DiffViewMode)}
                className="eka-select mt-1 font-mono text-xs"
              >
                <option value="unified">Unified</option>
                <option value="split">Split</option>
              </select>
            </label>
            <label className="block">
              <span className="eka-label">Filter files</span>
              <input
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
                placeholder="path, glob, or comma list"
                className="eka-input mt-1 w-60 font-mono text-xs"
              />
            </label>
            <label className="flex items-center gap-2 pb-1 text-xs text-muted">
              <input
                type="checkbox"
                checked={wrap}
                onChange={(event) => setWrap(event.target.checked)}
                className="accent-[var(--eka-accent)]"
              />
              Wrap long lines
            </label>
            <p className="ml-auto pb-1 font-mono text-[11px] text-muted">
              Comments: {commentCounts.open} open / {commentCounts.total} total
              {commentCounts.stale > 0 ? ` · ${commentCounts.stale} stale` : ""}
            </p>
          </section>

          {diffData.targetMoved || commentCounts.stale > 0 ? (
            <p className="rounded-xl border border-status-stale-border bg-status-stale-bg px-3 py-2 text-xs text-status-stale-text">
              {diffData.targetMoved
                ? "The target branch moved since this task started; the diff may be stale. "
                : ""}
              {commentCounts.stale > 0
                ? `${commentCounts.stale} saved comment(s) point at diff locations that no longer exist.`
                : ""}
            </p>
          ) : null}

          {isPartial && (strategy === "merge" || strategy === "rebase") ? (
            <p className="rounded-xl border border-status-warn-border bg-status-warn-bg px-3 py-2 text-xs text-status-warn-text">
              Partial approval cannot use {strategy}. Use squash or patch-only, or approve all files
              and hunks.
            </p>
          ) : null}

          <div className="space-y-3">
            {diffData.files.length === 0 ? (
              <p className="text-sm text-muted">No changes to review.</p>
            ) : visibleFiles.length === 0 ? (
              <p className="text-sm text-muted">No files match the current filter.</p>
            ) : (
              visibleFiles.map((file) => (
                <DiffFileSection
                  key={file.path}
                  file={file}
                  selected={effectiveSelections[file.path] ?? []}
                  mode={diffMode}
                  wrap={wrap}
                  comments={comments.filter((comment) => comment.filePath === file.path)}
                  onToggleFile={() =>
                    updateSelections(toggleFile(diffData, effectiveSelections, file.path))
                  }
                  onToggleHunk={(hunkId) =>
                    updateSelections(toggleHunk(effectiveSelections, file.path, hunkId))
                  }
                  onAddComment={(body, hunkId, line) => addComment(file.path, body, hunkId, line)}
                  onResolveComment={resolveComment}
                  onDeleteComment={removeComment}
                />
              ))
            )}
          </div>

          <section className="eka-card space-y-4 p-5">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void approve()}
                disabled={approveTask.isPending || diffData.files.length === 0}
                className="eka-button eka-button-primary"
              >
                {approveTask.isPending ? "Approving…" : "Approve"}
              </button>
              {confirmingReject ? (
                <>
                  <span className="text-xs text-status-danger-text">
                    Reject this task? The worktree and branch are deleted.
                  </span>
                  <button
                    type="button"
                    onClick={() => void reject()}
                    disabled={rejectTask.isPending}
                    className="eka-button eka-button-secondary"
                  >
                    {rejectTask.isPending ? "Rejecting…" : "Confirm reject"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmingReject(false)}
                    className="eka-button eka-button-quiet"
                  >
                    Cancel
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmingReject(true)}
                  disabled={rejectTask.isPending}
                  className="eka-button eka-button-secondary"
                >
                  Reject
                </button>
              )}
            </div>
            <label className="flex items-start gap-2 text-xs text-muted">
              <input
                type="checkbox"
                checked={createPullRequest && !isPartial}
                disabled={isPartial || approveTask.isPending}
                onChange={(event) => setCreatePullRequest(event.target.checked)}
              />
              <span>
                Create GitHub pull request from the task branch
                <span className="mt-0.5 block">
                  Pushes the branch with git and runs the GitHub CLI (`gh`) after full approval. The
                  branch must have committed changes and `gh` must be authenticated.
                </span>
              </span>
            </label>
            <div>
              <label htmlFor="review-notes" className="eka-kicker">
                Request changes
              </label>
              <textarea
                id="review-notes"
                value={notes}
                onChange={(event) => setNotes(event.target.value)}
                rows={3}
                placeholder="Describe the changes needed before approval."
                className="eka-textarea mt-1 text-sm"
              />
              <button
                type="button"
                onClick={() => void requestChangesNow()}
                disabled={requestChanges.isPending || notes.trim().length === 0}
                className="eka-button eka-button-secondary mt-2"
              >
                {requestChanges.isPending ? "Sending…" : "Send change request"}
              </button>
            </div>
          </section>

          <AuditList taskId={taskId} />
        </>
      ) : null}

      <IsolationWarningDialog
        open={confirmingRun}
        agentId={agentId ?? "builtin"}
        onAcknowledge={() => void startRunWithAgent()}
        onCancel={() => setConfirmingRun(false)}
        pending={adapterAck.isPending || startRun.isPending}
      />
    </div>
  );
}
