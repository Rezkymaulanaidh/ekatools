import type { DeploymentDto, DeployPreflightDto } from "@ekatools/shared";
import { useEffect, useRef, useState } from "react";
import { ErrorBanner } from "../components/ErrorBanner";
import { getSessionToken } from "../lib/api";
import {
  DEPLOY_ENVIRONMENTS,
  DEPLOY_PROVIDERS,
  type DeployEnvironment,
  type DeployProviderId,
  deploymentStatusStyle,
  formatDeployDuration,
  groupLogLines,
  parseDeployUrl,
  providerLabel,
} from "../lib/deploy";
import {
  logTextToLines,
  useCancelDeployment,
  useDeleteEnvVar,
  useDeployEvents,
  useDeployLog,
  useDeployment,
  useDeployments,
  useDeployPreflight,
  useEnvVars,
  useRollbackDeployment,
  useSetEnvVar,
  useStartDeployment,
} from "../lib/queries";

export interface DeployViewProps {
  projectId: string;
  onNavigate: (path: string) => void;
}

const PHASE_LABEL: Record<string, string> = {
  build: "build",
  upload: "upload",
  system: "system",
};

const PHASE_STYLE: Record<string, string> = {
  build: "text-status-info-text",
  upload: "text-status-warn-text",
  system: "text-muted",
};

function StatusBadge({ status }: { status: string }) {
  return (
    <span
      className={`inline-flex items-center rounded-sm border px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.12em] ${deploymentStatusStyle(status)}`}
    >
      {status}
    </span>
  );
}

function LogPanel({
  lines,
  live,
  logText,
}: {
  lines: string[];
  live: boolean;
  logText: string | undefined;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = scrollRef.current;
    if (node === null) return;
    node.scrollTop = node.scrollHeight;
  });
  const groups = groupLogLines(lines);
  const seenPhases = new Map<string, number>();
  const keyedGroups = groups.map((group) => {
    const occurrence = (seenPhases.get(group.phase) ?? 0) + 1;
    seenPhases.set(group.phase, occurrence);
    return { ...group, key: `${group.phase}-${occurrence}` };
  });
  const isEmpty = lines.length === 0 && (logText === undefined || logText.length === 0);
  return (
    <div className="rounded-sm border border-line bg-canvas">
      <div className="flex items-center justify-between border-b border-line px-2.5 py-1.5">
        <p className="eka-kicker">Deploy log</p>
        <p className="font-mono text-[10px] uppercase tracking-[0.14em] text-muted">
          {live ? "streaming…" : "idle"}
        </p>
      </div>
      <div ref={scrollRef} className="max-h-80 overflow-auto px-2.5 py-2">
        {isEmpty ? (
          <p className="font-mono text-[11px] text-muted">No log output yet.</p>
        ) : (
          <div className="space-y-1.5">
            {keyedGroups.map((group) => (
              <div key={group.key}>
                <p
                  className={`font-mono text-[10px] font-semibold uppercase tracking-[0.14em] ${PHASE_STYLE[group.phase] ?? "text-muted"}`}
                >
                  {PHASE_LABEL[group.phase] ?? group.phase}
                </p>
                <pre className="mt-0.5 overflow-x-auto whitespace-pre-wrap break-all font-mono text-[11px] leading-relaxed text-ink">
                  {group.lines.join("\n")}
                </pre>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function PreflightCard({
  preflight,
  environment,
  onEnvironmentChange,
}: {
  preflight: DeployPreflightDto;
  environment: DeployEnvironment;
  onEnvironmentChange: (environment: DeployEnvironment) => void;
}) {
  const buildCommand = preflight.buildCommand.join(" ");
  return (
    <section className="eka-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="eka-kicker">Preflight · {providerLabel(preflight.provider)}</p>
        <label className="flex items-center gap-2">
          <span className="eka-kicker">Environment</span>
          <select
            value={environment}
            onChange={(event) => onEnvironmentChange(event.target.value as DeployEnvironment)}
            className="rounded-sm border border-line bg-canvas px-2 py-1 font-mono text-xs text-ink focus:border-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--eka-focus)]"
          >
            {DEPLOY_ENVIRONMENTS.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </label>
      </div>
      {environment === "production" ? (
        <p className="mt-2 rounded-sm border border-status-danger-border bg-status-danger-bg px-2.5 py-1.5 font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-status-danger-text">
          Production · deploys to the live site
        </p>
      ) : null}
      <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-2 text-sm sm:grid-cols-3">
        <div>
          <dt className="eka-kicker">Branch</dt>
          <dd className="mt-0.5 font-mono text-xs">{preflight.branch}</dd>
        </div>
        <div>
          <dt className="eka-kicker">Commit</dt>
          <dd className="mt-0.5 break-all font-mono text-xs">{preflight.commitSha || "unknown"}</dd>
        </div>
        <div>
          <dt className="eka-kicker">Build → output</dt>
          <dd className="mt-0.5 break-all font-mono text-xs">
            {buildCommand} → {preflight.outputDir}/
          </dd>
        </div>
        <div>
          <dt className="eka-kicker">Token</dt>
          <dd className="mt-0.5 font-mono text-xs">
            {preflight.tokenPresent
              ? (preflight.tokenMasked ?? "present")
              : "missing — set it before deploying"}
          </dd>
        </div>
        <div>
          <dt className="eka-kicker">Provider CLI</dt>
          <dd className="mt-0.5 font-mono text-xs">
            {preflight.cliAvailable ? "installed" : "not found on PATH"}
          </dd>
        </div>
        <div>
          <dt className="eka-kicker">Working tree</dt>
          <dd className="mt-0.5 font-mono text-xs">{preflight.dirtyTree ? "dirty" : "clean"}</dd>
        </div>
      </dl>
      {preflight.missingEnvKeys.length > 0 ? (
        <ul className="mt-3 list-disc space-y-0.5 pl-4 text-xs text-status-warn-text">
          {preflight.missingEnvKeys.map((key) => (
            <li key={key}>missing env var: {key}</li>
          ))}
        </ul>
      ) : null}
      {preflight.warnings.length > 0 ? (
        <ul className="mt-2 list-disc space-y-0.5 pl-4 text-xs text-status-warn-text">
          {preflight.warnings.map((warning) => (
            <li key={warning}>{warning}</li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function HistoryRow({
  deployment,
  onRollback,
  rollbackPending,
}: {
  deployment: DeploymentDto;
  onRollback: (deployment: DeploymentDto) => void;
  rollbackPending: boolean;
}) {
  const url = deployment.url === null ? null : parseDeployUrl(deployment.url);
  const rollbackable = deployment.status === "ready" && !rollbackPending;
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-line py-2 last:border-b-0">
      <StatusBadge status={deployment.status} />
      <span className="font-mono text-xs font-semibold text-ink">
        {providerLabel(deployment.provider)}
      </span>
      <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-muted">
        {deployment.environment}
      </span>
      <span className="font-mono text-[11px] text-muted">{deployment.branch}</span>
      <span className="font-mono text-[10px] text-muted">{deployment.commitSha.slice(0, 7)}</span>
      <span className="font-mono text-[10px] text-muted">
        {formatDeployDuration(deployment.createdAt, deployment.finishedAt)}
      </span>
      {url !== null ? (
        <a
          href={url}
          target="_blank"
          rel="noreferrer"
          className="font-mono text-[11px] text-accent underline underline-offset-2"
        >
          open
        </a>
      ) : null}
      <span className="ml-auto font-mono text-[10px] text-muted">{deployment.id}</span>
      <button
        type="button"
        onClick={() => onRollback(deployment)}
        disabled={!rollbackable}
        className="eka-button eka-button-quiet"
      >
        Rollback
      </button>
    </li>
  );
}

function EnvVarsTable({ projectId }: { projectId: string }) {
  const envVars = useEnvVars(projectId);
  const setEnvVar = useSetEnvVar(projectId);
  const deleteEnvVar = useDeleteEnvVar(projectId);
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");
  const [provider, setProvider] = useState<DeployProviderId>("vercel");
  const [environment, setEnvironment] = useState<DeployEnvironment>("production");
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const submit = async () => {
    const trimmedKey = key.trim();
    if (trimmedKey.length === 0) return;
    try {
      await setEnvVar.mutateAsync({
        key: trimmedKey,
        value,
        provider,
        environment,
      });
      setKey("");
      setValue("");
    } catch {
      // Rendered through ErrorBanner.
    }
  };

  const rows = envVars.data?.envVars ?? [];
  return (
    <section className="eka-card p-4">
      <p className="eka-kicker">Environment variables</p>
      <p className="mt-1 text-xs leading-relaxed text-muted">
        Values are encrypted at rest and only sent masked. They are injected into the deploy process
        environment, never written to logs in plaintext.
      </p>
      {envVars.error ? (
        <div className="mt-2">
          <ErrorBanner error={envVars.error} title="Could not load env vars" />
        </div>
      ) : null}
      {setEnvVar.error ? (
        <div className="mt-2">
          <ErrorBanner error={setEnvVar.error} title="Could not save env var" />
        </div>
      ) : null}
      {deleteEnvVar.error ? (
        <div className="mt-2">
          <ErrorBanner error={deleteEnvVar.error} title="Could not delete env var" />
        </div>
      ) : null}
      {rows.length > 0 ? (
        <table className="mt-3 w-full text-left text-xs">
          <thead>
            <tr className="border-b border-line">
              <th className="eka-kicker py-1.5 pr-3 font-semibold">Key</th>
              <th className="eka-kicker py-1.5 pr-3 font-semibold">Scope</th>
              <th className="eka-kicker py-1.5 pr-3 font-semibold">Value</th>
              <th className="eka-kicker py-1.5 pr-3 font-semibold">Updated</th>
              <th className="eka-kicker py-1.5 font-semibold" aria-label="actions" />
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className="border-b border-line/70 last:border-b-0">
                <td className="py-1.5 pr-3 font-mono text-[11px] text-ink">{row.key}</td>
                <td className="py-1.5 pr-3 font-mono text-[10px] text-muted">
                  {row.provider ?? "all"} / {row.environment ?? "all"}
                </td>
                <td className="py-1.5 pr-3 font-mono text-[11px] text-muted">{row.maskedValue}</td>
                <td className="py-1.5 pr-3 font-mono text-[10px] text-muted">{row.updatedAt}</td>
                <td className="py-1.5 text-right">
                  {confirmDelete === row.id ? (
                    <span className="inline-flex items-center gap-1.5">
                      <span className="text-[10px] text-status-danger-text">Delete?</span>
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmDelete(null);
                          void deleteEnvVar.mutateAsync(row.id).catch(() => {});
                        }}
                        disabled={deleteEnvVar.isPending}
                        className="eka-button eka-button-quiet text-status-danger-text"
                      >
                        Confirm
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmDelete(null)}
                        className="eka-button eka-button-quiet"
                      >
                        Cancel
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDelete(row.id)}
                      className="eka-button eka-button-quiet"
                    >
                      Delete
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : !envVars.isLoading ? (
        <p className="mt-2 text-xs text-muted">No env vars stored yet.</p>
      ) : null}
      <div className="mt-3 flex flex-wrap items-end gap-2 border-t border-line pt-3">
        <label className="block">
          <span className="eka-kicker">Key</span>
          <input
            value={key}
            onChange={(event) => setKey(event.target.value)}
            placeholder="DATABASE_URL"
            className="mt-1 block w-48 rounded-sm border border-line bg-canvas px-2 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--eka-focus)]"
          />
        </label>
        <label className="block">
          <span className="eka-kicker">Value</span>
          <input
            type="password"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            autoComplete="off"
            className="mt-1 block w-56 rounded-sm border border-line bg-canvas px-2 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--eka-focus)]"
          />
        </label>
        <label className="block">
          <span className="eka-kicker">Provider</span>
          <select
            value={provider}
            onChange={(event) => setProvider(event.target.value as DeployProviderId)}
            className="mt-1 block rounded-sm border border-line bg-canvas px-2 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--eka-focus)]"
          >
            {DEPLOY_PROVIDERS.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="eka-kicker">Environment</span>
          <select
            value={environment}
            onChange={(event) => setEnvironment(event.target.value as DeployEnvironment)}
            className="mt-1 block rounded-sm border border-line bg-canvas px-2 py-1.5 font-mono text-xs text-ink focus:border-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--eka-focus)]"
          >
            {DEPLOY_ENVIRONMENTS.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          onClick={() => void submit()}
          disabled={setEnvVar.isPending || key.trim().length === 0}
          className="eka-button eka-button-secondary"
        >
          {setEnvVar.isPending ? "Saving…" : "Add"}
        </button>
      </div>
    </section>
  );
}

export function DeployView({ projectId, onNavigate }: DeployViewProps) {
  const tokenPresent = getSessionToken() !== null;
  const [provider, setProvider] = useState<DeployProviderId>("vercel");
  const [environment, setEnvironment] = useState<DeployEnvironment>("production");
  const [confirmed, setConfirmed] = useState(false);
  const [rollbackTarget, setRollbackTarget] = useState<DeploymentDto | null>(null);
  const [startedId, setStartedId] = useState<string | null>(null);

  const preflight = useDeployPreflight(projectId, provider);
  const deployments = useDeployments(projectId);
  const startDeployment = useStartDeployment(projectId);
  const cancelDeployment = useCancelDeployment(projectId);
  const rollbackDeployment = useRollbackDeployment(projectId);

  const history = deployments.data?.deployments ?? [];
  const active = history.find(
    (deployment) => deployment.status === "queued" || deployment.status === "building",
  );
  const focusId = active?.id ?? startedId;
  const detail = useDeployment(focusId ?? null);
  const current =
    detail.data?.deployment ??
    history.find((deployment) => deployment.id === focusId) ??
    history[0];
  const events = useDeployEvents(current?.id ?? null);
  const deployLog = useDeployLog(
    events.status === "done" || events.status === "error" ? (current?.id ?? null) : null,
    current?.status === "building" ? 3000 : false,
  );

  const sseLines = events.lines.map((entry) => entry.text);
  const fallbackLines = logTextToLines(deployLog.data);
  const logLines = sseLines.length > 0 ? sseLines : fallbackLines;

  const changeProvider = (next: DeployProviderId) => {
    setProvider(next);
    setConfirmed(false);
  };
  const changeEnvironment = (next: DeployEnvironment) => {
    setEnvironment(next);
    setConfirmed(false);
  };

  const deploy = async () => {
    if (!confirmed) return;
    try {
      const result = await startDeployment.mutateAsync({
        provider,
        environment,
        confirm: true,
      });
      setStartedId(result.deployment.id);
      setConfirmed(false);
    } catch {
      // Rendered through ErrorBanner.
    }
  };

  const confirmRollback = async () => {
    if (rollbackTarget === null) return;
    try {
      await rollbackDeployment.mutateAsync(rollbackTarget.id);
      setRollbackTarget(null);
    } catch {
      // Rendered through ErrorBanner.
    }
  };

  if (!tokenPresent) {
    return (
      <section className="eka-card mx-auto max-w-2xl p-6">
        <p className="eka-kicker">Session required</p>
        <h1 className="mt-2 font-display text-2xl font-semibold text-ink">
          Open this studio via <code>eka open</code>
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-muted">
          The deploy view needs the session token printed by the CLI.
        </p>
      </section>
    );
  }

  const preflightData = preflight.data;
  const isLive = events.status === "live" || events.status === "connecting";
  const deployUrl = current?.url ?? null;
  const finalUrl = deployUrl === null ? null : parseDeployUrl(deployUrl);
  const failed =
    current !== undefined && (current.status === "failed" || current.status === "cancelled");

  return (
    <div className="eka-reveal space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <button
            type="button"
            onClick={() => onNavigate(`/p/${projectId}`)}
            className="eka-button eka-button-quiet"
          >
            ← Project overview
          </button>
          <p className="eka-kicker mt-2">Deploy</p>
          <h1 className="mt-1 font-display text-3xl font-semibold tracking-tight text-ink">
            Ship this build
          </h1>
          <p className="mt-1 text-sm text-muted">
            Every deploy needs explicit confirmation; production deploys are labeled.
          </p>
        </div>
      </header>

      <div className="flex flex-wrap gap-2" role="tablist" aria-label="Deploy provider">
        {DEPLOY_PROVIDERS.map((option) => (
          <button
            key={option.id}
            type="button"
            role="tab"
            aria-selected={provider === option.id}
            onClick={() => changeProvider(option.id)}
            className={
              provider === option.id
                ? "eka-button eka-button-primary"
                : "eka-button eka-button-secondary"
            }
          >
            {option.label}
          </button>
        ))}
      </div>

      {preflight.error ? <ErrorBanner error={preflight.error} title="Preflight failed" /> : null}
      {deployments.error ? (
        <ErrorBanner error={deployments.error} title="Could not load deployments" />
      ) : null}
      {startDeployment.error ? (
        <ErrorBanner error={startDeployment.error} title="Could not start deployment" />
      ) : null}
      {cancelDeployment.error ? (
        <ErrorBanner error={cancelDeployment.error} title="Could not cancel deployment" />
      ) : null}
      {rollbackDeployment.error ? (
        <ErrorBanner error={rollbackDeployment.error} title="Could not roll back" />
      ) : null}

      {preflight.isLoading ? (
        <p className="text-sm text-muted">Running preflight…</p>
      ) : preflightData !== undefined ? (
        <PreflightCard
          preflight={preflightData}
          environment={environment}
          onEnvironmentChange={changeEnvironment}
        />
      ) : null}

      <section className="eka-card p-4">
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(event) => setConfirmed(event.target.checked)}
              className="mt-0.5 accent-[var(--eka-accent)]"
            />
            <span className="text-xs leading-relaxed text-ink">
              I have reviewed the target above
              {environment === "production" ? " and understand this deploys to production" : ""}.
            </span>
          </label>
          <button
            type="button"
            onClick={() => void deploy()}
            disabled={!confirmed || startDeployment.isPending}
            className="eka-button eka-button-primary"
          >
            {startDeployment.isPending ? "Starting…" : `Deploy to ${providerLabel(provider)}`}
          </button>
          {active !== undefined ? (
            <button
              type="button"
              onClick={() => void cancelDeployment.mutateAsync(active.id).catch(() => {})}
              disabled={cancelDeployment.isPending}
              className="eka-button eka-button-secondary"
            >
              Cancel deploy
            </button>
          ) : null}
        </div>
        {environment === "production" ? (
          <p className="mt-2 font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-status-danger-text">
            Production deploy · requires the checkbox above
          </p>
        ) : null}
      </section>

      {current !== undefined ? (
        <section className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={current.status} />
            <span className="font-mono text-[11px] text-muted">
              {providerLabel(current.provider)} · {current.environment} · {current.branch} ·{" "}
              {formatDeployDuration(current.createdAt, current.finishedAt)}
            </span>
            {finalUrl !== null ? (
              <a
                href={finalUrl}
                target="_blank"
                rel="noreferrer"
                className="font-mono text-[11px] text-accent underline underline-offset-2"
              >
                {finalUrl}
              </a>
            ) : null}
          </div>
          {failed ? (
            <div className="rounded-sm border border-status-danger-border bg-status-danger-bg px-3 py-2.5 text-status-danger-text">
              <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em]">
                Deployment {current.status}
              </p>
              <p className="mt-1 text-sm font-medium">
                No URL was recorded. The build log is kept at{" "}
                <span className="font-mono">{current.logPath ?? "(log unavailable)"}</span>.
              </p>
            </div>
          ) : null}
          <LogPanel lines={logLines} live={isLive} logText={deployLog.data} />
        </section>
      ) : null}

      <section className="eka-card p-4">
        <p className="eka-kicker">Deployment history</p>
        {history.length === 0 ? (
          !deployments.isLoading ? (
            <p className="mt-2 text-xs text-muted">No deployments yet.</p>
          ) : null
        ) : (
          <ol className="mt-2">
            {[...history]
              .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
              .map((deployment) => (
                <HistoryRow
                  key={deployment.id}
                  deployment={deployment}
                  onRollback={setRollbackTarget}
                  rollbackPending={rollbackDeployment.isPending}
                />
              ))}
          </ol>
        )}
      </section>

      <EnvVarsTable projectId={projectId} />

      {rollbackTarget !== null ? (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 px-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="rollback-title"
            className="eka-card w-full max-w-lg p-5"
          >
            <p className="eka-kicker">Rollback</p>
            <h2 id="rollback-title" className="mt-1 font-display text-xl font-semibold text-ink">
              Roll back to {rollbackTarget.id}?
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-muted">
              Promotes {providerLabel(rollbackTarget.provider)} deployment{" "}
              <span className="font-mono">{rollbackTarget.id}</span> ({rollbackTarget.environment},{" "}
              {rollbackTarget.branch}) to live. A new deployment record is written; nothing is
              deleted.
            </p>
            <div className="mt-5 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void confirmRollback()}
                disabled={rollbackDeployment.isPending}
                className="eka-button eka-button-primary"
              >
                {rollbackDeployment.isPending ? "Rolling back…" : "Confirm rollback"}
              </button>
              <button
                type="button"
                onClick={() => setRollbackTarget(null)}
                disabled={rollbackDeployment.isPending}
                className="eka-button eka-button-quiet"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
