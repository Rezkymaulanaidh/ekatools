import { describe, expect, it } from "vitest";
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
});
