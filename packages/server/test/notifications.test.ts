import type { DesktopNotificationInput } from "@ekatools/core";
import { readProjectConfig, writeProjectConfig } from "@ekatools/core";
import { afterEach, describe, expect, it } from "vitest";
import { cleanupDirs, createTestApp, jsonRequest, seedPlan } from "./helpers";

afterEach(() => {
  cleanupDirs();
});

async function setup(desktop: boolean) {
  const seeded = await seedPlan();
  const config = readProjectConfig(seeded.dir);
  writeProjectConfig(seeded.dir, {
    ...config,
    notifications: { desktop },
  });
  const notifications: DesktopNotificationInput[] = [];
  const testApp = await createTestApp({
    projectRoot: seeded.dir,
    homeDir: seeded.homeDir,
    init: false,
    runStarter: async () => ({ status: "succeeded", exitCode: 0 }),
    notifyDesktop: async (input) => {
      notifications.push(input);
    },
  });
  return { ...testApp, notifications };
}

describe("run desktop notifications", () => {
  it("sends a desktop notification when an enabled task run awaits review", async () => {
    const { app, close, notifications } = await setup(true);
    try {
      const response = await jsonRequest(app, "/api/tasks/T-01/run", {
        method: "POST",
        body: {},
      });
      expect(response.status).toBe(202);
      const deadline = Date.now() + 2000;
      while (notifications.length === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(notifications).toEqual([{ kind: "awaiting_review", taskId: "T-01" }]);
    } finally {
      close();
    }
  });

  it("does not notify when desktop notifications are disabled", async () => {
    const { app, close, notifications } = await setup(false);
    try {
      const response = await jsonRequest(app, "/api/tasks/T-01/run", {
        method: "POST",
        body: {},
      });
      expect(response.status).toBe(202);
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(notifications).toHaveLength(0);
    } finally {
      close();
    }
  });
});
