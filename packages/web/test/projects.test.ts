import { describe, expect, it } from "vitest";
import {
  archiveProjectConfirmationMessage,
  backupRestoreConfirmationMessage,
  formatBackupSize,
} from "../src/lib/projects";
import { createProjectPayload, projectRemovalConfirmationMessage } from "../src/lib/queries";

describe("createProjectPayload", () => {
  it("includes the selected template and trims text fields", () => {
    expect(
      createProjectPayload({
        name: "  Demo App ",
        idea: "  Local idea ",
        template: "vite-spa",
      }),
    ).toEqual({ name: "Demo App", idea: "Local idea", template: "vite-spa" });
  });

  it("omits empty idea and empty template", () => {
    expect(createProjectPayload({ name: "Demo", idea: "   ", template: "" })).toEqual({
      name: "Demo",
    });
    expect(createProjectPayload({ name: "Demo", template: null })).toEqual({ name: "Demo" });
  });

  it("explains that workspace removal keeps project files and local state", () => {
    const message = projectRemovalConfirmationMessage("Demo", "/tmp/demo");
    expect(message).toContain("Demo");
    expect(message).toContain("/tmp/demo");
    expect(message).toContain("kept");
  });

  it("formats backup sizes for the recovery panel", () => {
    expect(formatBackupSize(0)).toBe("0 B");
    expect(formatBackupSize(512)).toBe("512 B");
    expect(formatBackupSize(1536)).toBe("1.5 KB");
    expect(formatBackupSize(10 * 1024 * 1024)).toBe("10.0 MB");
    expect(formatBackupSize(Number.NaN)).toBe("0 B");
  });

  it("confirms archiving and backup restore with clear recovery wording", () => {
    const archive = archiveProjectConfirmationMessage("Demo");
    expect(archive).toContain('Archive "Demo"');
    expect(archive).toContain("restore");
    const defaultRestore = backupRestoreConfirmationMessage("Demo");
    expect(defaultRestore).toContain("original project folder");
    const targetRestore = backupRestoreConfirmationMessage("Demo", " restored/demo ");
    expect(targetRestore).toContain("restored/demo");
    expect(targetRestore).toContain("never overwritten");
  });
});
