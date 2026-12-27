import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

describe("inu-campus-extension manifest & bundle", () => {
  it("declares valid Manifest V3 permissions and INU host_permissions including library and LMS", () => {
    const manifestPath = resolve(process.cwd(), "public/manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf-8"));

    expect(manifest.manifest_version).toBe(3);
    expect(manifest.name).toBe("인천대 서비스 연동 도우미");
    expect(manifest.permissions).toEqual(
      expect.arrayContaining([
        "tabs",
        "scripting",
        "storage",
        "cookies",
        "webNavigation",
        "alarms",
        "notifications",
      ]),
    );
    expect(manifest.host_permissions).toEqual(
      expect.arrayContaining([
        "https://portal.inu.ac.kr/*",
        "http://erp.inu.ac.kr/*",
        "https://erp.inu.ac.kr/*",
        "https://lms.inu.ac.kr/*",
        "https://lib.inu.ac.kr/*",
        "https://inu-agent-core.inuappcenter.kr/*",
      ]),
    );
    expect(manifest.background?.service_worker).toBe("background.js");
  });

  it("bundles @inu-appcenter/inu-action-core without bare module specifiers in dist outputs", () => {
    for (const file of ["dist/background.js", "dist/content.js", "dist/popup.js"]) {
      const content = readFileSync(resolve(process.cwd(), file), "utf-8");
      expect(content).not.toContain('"@inu-appcenter/inu-action-core"');
      expect(content).not.toContain("'@inu-appcenter/inu-action-core'");
      expect(content).not.toContain('"@inu-appcenter/unidorm-portal-helper"');
    }
  });
});
