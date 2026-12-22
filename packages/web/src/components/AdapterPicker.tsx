import type { AdapterInfoDto } from "../lib/adapters";
import { BUILTIN_AGENT_ID, formatAdapterLabel, selectAdapters } from "../lib/adapters";

export interface AdapterPickerProps {
  adapters: AdapterInfoDto[];
  value: string | null;
  onChange: (agentId: string | null) => void;
  disabled?: boolean;
}

export function AdapterPicker({ adapters, value, onChange, disabled }: AdapterPickerProps) {
  const { available, unavailable } = selectAdapters(adapters);
  const selected = value ?? BUILTIN_AGENT_ID;
  const name = "eka-adapter-picker";

  const option = (id: string, label: string, subtext: string | null, isEnabled: boolean) => {
    const checked = selected === id;
    return (
      <label
        key={id}
        className={`flex items-start gap-2 rounded-sm border px-2.5 py-2 ${
          checked ? "border-accent bg-canvas" : "border-line bg-canvas"
        } ${isEnabled ? "cursor-pointer" : "cursor-not-allowed opacity-50"}`}
      >
        <input
          type="radio"
          name={name}
          value={id}
          checked={checked}
          disabled={disabled || !isEnabled}
          onChange={() => onChange(id === BUILTIN_AGENT_ID ? null : id)}
          className="mt-0.5 accent-[var(--eka-accent)]"
        />
        <span className="min-w-0">
          <span className="block font-mono text-xs font-semibold text-ink">{label}</span>
          {subtext ? (
            <span className="mt-0.5 block font-mono text-[10px] text-muted">{subtext}</span>
          ) : null}
        </span>
      </label>
    );
  };

  return (
    <fieldset disabled={disabled} className="min-w-0">
      <legend className="eka-kicker">Execution engine</legend>
      <div className="mt-1 space-y-1.5">
        {option(BUILTIN_AGENT_ID, "built-in", "policy enforced, any provider", true)}
        {available.map((adapter) =>
          option(adapter.id, formatAdapterLabel(adapter), `binary: ${adapter.binary}`, true),
        )}
        {unavailable.map((adapter) =>
          option(
            adapter.id,
            formatAdapterLabel(adapter),
            adapter.installHint ?? `binary not found: ${adapter.binary}`,
            false,
          ),
        )}
      </div>
    </fieldset>
  );
}
