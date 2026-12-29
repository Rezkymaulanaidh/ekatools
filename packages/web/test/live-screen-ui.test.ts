import type { ChatLiveScreenCapability } from "@ekatools/shared";
import { describe, expect, it } from "vitest";
import {
  liveScreenDisabledReason,
  visionOverridePatch,
  visionOverrideSummary,
} from "../src/lib/live-screen";

const SUPPORTED: ChatLiveScreenCapability = {
  model: "openai/gpt-4.1",
  supported: true,
  override: "auto",
  reason: "detected",
  frameAvailable: false,
};

describe("live screen UI helpers", () => {
  it("explains why live screen is unavailable", () => {
    expect(liveScreenDisabledReason(SUPPORTED, true)).toBeNull();
    expect(
      liveScreenDisabledReason(
        {
          ...SUPPORTED,
          model: null,
          supported: false,
          reason: "unresolved_model",
        },
        true,
      ),
    ).toMatch(/executor model/i);
    expect(
      liveScreenDisabledReason(
        {
          ...SUPPORTED,
          supported: false,
          override: "disabled",
          reason: "override_disabled",
        },
        true,
      ),
    ).toMatch(/disabled/i);
    expect(
      liveScreenDisabledReason(
        {
          ...SUPPORTED,
          supported: false,
          reason: "unsupported_model",
        },
        true,
      ),
    ).toMatch(/image/i);
    expect(liveScreenDisabledReason(SUPPORTED, false)).toMatch(/browser/i);
  });

  it("summarizes vision override settings and warnings", () => {
    expect(visionOverrideSummary("openai/gpt-4.1", "auto")).toEqual({
      supported: true,
      reason: "detected",
      warning: null,
    });
    expect(visionOverrideSummary("openai/gpt-4.1", "enabled")).toEqual({
      supported: true,
      reason: "override_enabled",
      warning: null,
    });
    const unsupported = visionOverrideSummary("custom/model", "auto");
    expect(unsupported.supported).toBe(false);
    expect(unsupported.reason).toBe("unsupported_model");
    expect(unsupported.warning).toMatch(/image/i);

    const forced = visionOverrideSummary("custom/model", "enabled");
    expect(forced.supported).toBe(true);
    expect(forced.reason).toBe("override_enabled");
    expect(forced.warning).toMatch(/not recognized/i);

    const disabled = visionOverrideSummary("openai/gpt-4.1", "disabled");
    expect(disabled.supported).toBe(false);
    expect(disabled.reason).toBe("override_disabled");
    expect(disabled.warning).toMatch(/disabled/i);

    const unresolved = visionOverrideSummary(null, "auto");
    expect(unresolved.supported).toBe(false);
    expect(unresolved.reason).toBe("unresolved_model");
    expect(unresolved.warning).toMatch(/executor model/i);
  });

  it("builds the config patch shape used by settings and tests", () => {
    expect(visionOverridePatch("enabled")).toEqual({
      liveScreen: { visionOverride: "enabled" },
    });
  });
});
