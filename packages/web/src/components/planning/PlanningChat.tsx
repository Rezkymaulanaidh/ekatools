import type { PlanningSessionDto } from "@ekatools/shared";
import { type FormEvent, useEffect, useState } from "react";
import {
  useDraftPlanningPromptMutation,
  usePlanningSession,
  useResetPlanningMutation,
  useSendPlanningMessageMutation,
} from "../../lib/queries";
import { ErrorBanner } from "../ErrorBanner";

export interface PlanningChatProps {
  session: PlanningSessionDto | null;
  loading?: boolean;
  sending?: boolean;
  drafting?: boolean;
  generating?: boolean;
  error?: unknown;
  onSend: (content: string) => void | Promise<void>;
  onDraft: (instruction?: string) => void | Promise<void>;
  onReset: () => void | Promise<void>;
  onGenerate: (prompt: string) => void | Promise<void>;
}

/** Return the editable prompt when it can be used to generate a plan. */
export function planningPromptForGeneration(
  session: PlanningSessionDto | null,
  draft: string,
): string | null {
  const prompt = (draft.trim() || session?.promptDraft.trim() || "").trim();
  return prompt.length > 0 ? prompt : null;
}

export function PlanningChat({
  session,
  loading = false,
  sending = false,
  drafting = false,
  generating = false,
  error = null,
  onSend,
  onDraft,
  onReset,
  onGenerate,
}: PlanningChatProps) {
  const [message, setMessage] = useState("");
  const [promptDraft, setPromptDraft] = useState(session?.promptDraft ?? "");
  const busy = sending || drafting || generating;

  useEffect(() => {
    setPromptDraft(session?.promptDraft ?? "");
  }, [session?.promptDraft]);

  const submitMessage = (event: FormEvent) => {
    event.preventDefault();
    const content = message.trim();
    if (!content || sending) return;
    setMessage("");
    void onSend(content);
  };

  const draftPrompt = () => {
    if (busy) return;
    void onDraft();
  };

  const generatePlan = () => {
    const prompt = planningPromptForGeneration(session, promptDraft);
    if (!prompt || busy) return;
    void onGenerate(prompt);
  };

  const messages = session?.messages ?? [];

  return (
    <section className="eka-card space-y-4 p-5" aria-labelledby="guided-planning-heading">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="eka-kicker">Planning chat</p>
          <h2
            id="guided-planning-heading"
            className="mt-1 font-display text-xl font-medium text-ink"
          >
            Custom plan (Guided)
          </h2>
          <p className="mt-1 text-xs leading-relaxed text-muted">
            Answer the planner's questions, draft an editable prompt, then generate a plan from it.
            This stays separate from the automatic plan button.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void onReset()}
          disabled={busy || (!session && messages.length === 0 && !promptDraft)}
          className="eka-button eka-button-quiet"
        >
          Reset chat
        </button>
      </div>

      {error ? <ErrorBanner error={error} title="Planning chat failed" /> : null}

      <div className="max-h-80 space-y-2 overflow-auto rounded-xl border border-line bg-canvas p-3">
        {loading ? (
          <p className="text-xs text-muted">Loading planning chat…</p>
        ) : messages.length === 0 ? (
          <p className="text-xs leading-relaxed text-muted">
            Start by describing your idea or the product decisions you want the PRD to capture. The
            planner will ask focused questions before drafting a prompt.
          </p>
        ) : (
          messages.map((item) => (
            <div
              key={item.id}
              className={`rounded-xl border px-3 py-2 text-sm leading-relaxed ${
                item.role === "user"
                  ? "ml-6 border-accent/30 bg-surface text-ink"
                  : "mr-6 border-line bg-surface2/60 text-ink"
              }`}
            >
              <p className="eka-kicker mb-1">{item.role === "user" ? "You" : "Planner"}</p>
              <p className="whitespace-pre-wrap">{item.content}</p>
            </div>
          ))
        )}
      </div>

      <form onSubmit={submitMessage} className="space-y-2">
        <label className="block">
          <span className="eka-label">Message to planner</span>
          <textarea
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            rows={3}
            maxLength={20000}
            placeholder="Describe the product, constraints, users and must-have features…"
            className="mt-1 w-full rounded-xl border border-line bg-canvas px-3 py-2 text-sm text-ink"
          />
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="submit"
            disabled={message.trim().length === 0 || sending}
            className="eka-button eka-button-primary"
          >
            {sending ? "Sending…" : "Send message"}
          </button>
          <button
            type="button"
            onClick={draftPrompt}
            disabled={busy}
            className="eka-button eka-button-secondary"
          >
            {drafting ? "Drafting prompt…" : "Draft prompt"}
          </button>
        </div>
      </form>

      <div className="space-y-2 border-t border-line pt-3">
        <label className="block">
          <span className="eka-label">Plan prompt</span>
          <textarea
            value={promptDraft}
            onChange={(event) => setPromptDraft(event.target.value)}
            rows={5}
            maxLength={2000000}
            placeholder="Draft a prompt from the planning chat, or write and edit one here."
            className="mt-1 w-full rounded-xl border border-line bg-canvas px-3 py-2 font-mono text-xs leading-relaxed text-ink"
          />
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={generatePlan}
            disabled={
              planningPromptForGeneration(session, promptDraft) === null || generating || busy
            }
            className="eka-button eka-button-primary"
          >
            {generating ? "Generating plan…" : "Generate plan from prompt"}
          </button>
          <span className="text-[11px] text-muted">
            The prompt is sent to the planner and replaces the PRD as a new version.
          </span>
        </div>
      </div>
    </section>
  );
}

export interface GuidedPlanningPanelProps {
  projectId: string;
  generating?: boolean;
  onGeneratePrompt: (prompt: string) => Promise<void> | void;
}

export function GuidedPlanningPanel({
  projectId,
  generating = false,
  onGeneratePrompt,
}: GuidedPlanningPanelProps) {
  const session = usePlanningSession(projectId);
  const send = useSendPlanningMessageMutation(projectId);
  const draft = useDraftPlanningPromptMutation(projectId);
  const reset = useResetPlanningMutation(projectId);

  const error = session.error ?? send.error ?? draft.error ?? reset.error;

  return (
    <PlanningChat
      session={session.data?.session ?? null}
      loading={session.isLoading}
      sending={send.isPending}
      drafting={draft.isPending}
      generating={generating}
      error={error}
      onSend={async (content) => {
        try {
          await send.mutateAsync({ content });
        } catch {
          // Error is rendered through ErrorBanner.
        }
      }}
      onDraft={async () => {
        try {
          await draft.mutateAsync({});
        } catch {
          // Error is rendered through ErrorBanner.
        }
      }}
      onReset={async () => {
        try {
          await reset.mutateAsync();
        } catch {
          // Error is rendered through ErrorBanner.
        }
      }}
      onGenerate={async (prompt) => {
        try {
          await onGeneratePrompt(prompt);
        } catch {
          // Error is rendered by the parent mutation banner.
        }
      }}
    />
  );
}
