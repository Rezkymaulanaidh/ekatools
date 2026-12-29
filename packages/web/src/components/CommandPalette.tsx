import {
  type KeyboardEvent as ReactKeyboardEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  filterPaletteCommands,
  movePaletteSelection,
  type PaletteCommand,
} from "../lib/command-palette";
import { Icon } from "./Icon";

export interface CommandPaletteProps {
  open: boolean;
  commands: readonly PaletteCommand[];
  onClose: () => void;
  onExecute: (command: PaletteCommand) => void;
}

interface CommandGroup {
  group: string;
  items: Array<{ command: PaletteCommand; index: number }>;
}

export function CommandPalette({ open, commands, onClose, onExecute }: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);
  const baseId = useId();
  const listboxId = `${baseId}-listbox`;

  const filtered = useMemo(() => filterPaletteCommands(commands, query), [commands, query]);

  const groups = useMemo<CommandGroup[]>(() => {
    const byGroup = new Map<string, CommandGroup>();
    filtered.forEach((command, index) => {
      const existing = byGroup.get(command.group);
      if (existing) {
        existing.items.push({ command, index });
      } else {
        byGroup.set(command.group, {
          group: command.group,
          items: [{ command, index }],
        });
      }
    });
    return [...byGroup.values()];
  }, [filtered]);

  const activeIndex =
    filtered.length === 0 ? -1 : Math.min(Math.max(selectedIndex, 0), filtered.length - 1);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setSelectedIndex(0);
    previouslyFocusedRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => {
      cancelAnimationFrame(frame);
      document.body.style.overflow = previousOverflow;
      const target = previouslyFocusedRef.current;
      previouslyFocusedRef.current = null;
      if (target?.isConnected) target.focus();
    };
  }, [open]);

  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const option = document.getElementById(`${baseId}-option-${activeIndex}`);
    if (option && typeof option.scrollIntoView === "function") {
      option.scrollIntoView({ block: "nearest" });
    }
  }, [open, activeIndex, baseId]);

  if (!open) return null;

  const execute = (command: PaletteCommand | undefined) => {
    if (!command) return;
    onExecute(command);
  };

  const handleInputKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setSelectedIndex((current) =>
        movePaletteSelection(
          filtered.length === 0 ? -1 : Math.min(Math.max(current, 0), filtered.length - 1),
          filtered.length,
          "down",
        ),
      );
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setSelectedIndex((current) =>
        movePaletteSelection(
          filtered.length === 0 ? -1 : Math.min(Math.max(current, 0), filtered.length - 1),
          filtered.length,
          "up",
        ),
      );
    } else if (event.key === "Home") {
      event.preventDefault();
      if (filtered.length > 0) setSelectedIndex(0);
    } else if (event.key === "End") {
      event.preventDefault();
      if (filtered.length > 0) setSelectedIndex(filtered.length - 1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      execute(filtered[activeIndex]);
    }
  };

  const handleDialogKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key === "Tab") {
      const focusable = Array.from(
        dialogRef.current?.querySelectorAll<HTMLElement>(
          'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ) ?? [],
      ).filter((element) => element.tabIndex >= 0);
      if (focusable.length === 0) {
        event.preventDefault();
        inputRef.current?.focus();
        return;
      }
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (!first || !last) return;
      if (event.shiftKey) {
        if (
          document.activeElement === first ||
          !dialogRef.current?.contains(document.activeElement)
        ) {
          event.preventDefault();
          last.focus();
        }
      } else if (
        document.activeElement === last ||
        !dialogRef.current?.contains(document.activeElement)
      ) {
        event.preventDefault();
        first.focus();
      }
    }
  };

  return (
    <div className="eka-fade fixed inset-0 z-[70] flex items-start justify-center bg-black/35 px-4 pt-[11vh]">
      <button
        type="button"
        tabIndex={-1}
        aria-label="Close command palette"
        onClick={onClose}
        className="absolute inset-0 cursor-default"
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onKeyDown={handleDialogKeyDown}
        className="eka-reveal relative w-full max-w-xl overflow-hidden rounded-2xl border border-line bg-surface shadow-overlay"
      >
        <div className="flex items-center gap-2.5 border-b border-line px-4">
          <Icon name="terminal" size={16} className="shrink-0 text-muted" />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={listboxId}
            aria-activedescendant={activeIndex >= 0 ? `${baseId}-option-${activeIndex}` : undefined}
            aria-autocomplete="list"
            aria-label="Search commands"
            placeholder="Search commands, projects, tags…"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={handleInputKeyDown}
            className="min-h-[52px] flex-1 bg-transparent text-sm text-ink outline-none placeholder:text-muted"
            autoComplete="off"
            spellCheck={false}
          />
          <kbd className="shrink-0 rounded-md border border-line bg-canvas px-1.5 py-0.5 font-mono text-[10px] text-muted">
            Esc
          </kbd>
        </div>

        <div
          id={listboxId}
          role="listbox"
          aria-label="Commands"
          className="max-h-[min(58vh,420px)] overflow-y-auto p-2"
        >
          {filtered.length === 0 ? (
            <div role="status" className="px-4 py-10 text-center">
              <p className="text-sm font-medium text-ink">No commands found</p>
              <p className="mt-1 text-xs text-muted">
                Try a project name, tag, route, or action like “board”.
              </p>
            </div>
          ) : (
            groups.map((group) => {
              return (
                <div key={group.group} className="mb-1">
                  <p className="px-2.5 pb-1 pt-2 text-[10px] font-medium uppercase tracking-[0.08em] text-muted">
                    {group.group}
                  </p>
                  <div className="space-y-0.5">
                    {group.items.map(({ command, index }) => {
                      const active = index === activeIndex;
                      return (
                        <button
                          key={command.id}
                          type="button"
                          id={`${baseId}-option-${index}`}
                          role="option"
                          aria-selected={active}
                          tabIndex={-1}
                          onMouseMove={() => setSelectedIndex(index)}
                          onMouseDown={(event) => event.preventDefault()}
                          onClick={() => execute(command)}
                          className={`flex w-full cursor-pointer items-center justify-between gap-3 rounded-[10px] border-0 bg-transparent px-2.5 py-2 text-left text-[13px] transition-colors duration-100 ${
                            active
                              ? "bg-accent-soft text-accent-strong"
                              : "text-ink hover:bg-canvas"
                          }`}
                        >
                          <span className="truncate">{command.label}</span>
                          {active ? (
                            <span
                              aria-hidden="true"
                              className="shrink-0 font-mono text-[11px] text-muted"
                            >
                              ↵
                            </span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-4 py-2.5 text-[11px] text-muted">
          <span>↑↓ navigate · Enter select · Esc close</span>
          <span className="font-mono tabular-nums">{filtered.length} results</span>
        </div>
      </div>
    </div>
  );
}
