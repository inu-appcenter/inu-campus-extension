import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ChromeAgentSessionStore,
  ChromePendingRefreshStore,
  ChromeSessionCredentialStore,
  ChromeSessionSecretStore,
  ChromeSnapshotTimestampStore,
} from "../background/credentialStore";
import { maskStudentId, runExtensionMaintenance } from "../background/agentSync";

describe("Chrome persistent credential & session stores", () => {
  const originalChrome = (globalThis as Record<string, unknown>).chrome;
  let localStore: Record<string, unknown>;

  beforeEach(() => {
    localStore = {};
    (globalThis as Record<string, unknown>).chrome = {
      storage: {
        local: {
          get: vi.fn(async (keys?: string | string[] | null) => {
            if (keys == null) return { ...localStore };
            const list = Array.isArray(keys) ? keys : [keys];
            const out: Record<string, unknown> = {};
            for (const k of list) {
              if (k in localStore) out[k] = localStore[k];
            }
            return out;
          }),
          set: vi.fn(async (items: Record<string, unknown>) => {
            Object.assign(localStore, items);
          }),
          remove: vi.fn(async (keys: string | string[]) => {
            const list = Array.isArray(keys) ? keys : [keys];
            for (const k of list) delete localStore[k];
          }),
        },
      },
      notifications: {
        create: vi.fn((_id: string, _opts: unknown, cb?: () => void) => cb?.()),
      },
      runtime: {
        getURL: vi.fn((p: string) => `chrome-extension://test/${p}`),
      },
    };
  });

  afterEach(() => {
    (globalThis as Record<string, unknown>).chrome = originalChrome;
    vi.restoreAllMocks();
  });

  it("persists portal credentials and domain secrets in chrome.storage.local", async () => {
    await ChromeSessionCredentialStore.saveCredentials({
      studentId: "202301234",
      password: "secret",
    });
    expect(await ChromeSessionCredentialStore.getCredentials()).toEqual({
      studentId: "202301234",
      password: "secret",
    });
    expect(ChromeSessionCredentialStore.isEphemeralActive()).toBe(false);

    await ChromeSessionSecretStore.setItem("lms_token", "tok_123");
    expect(await ChromeSessionSecretStore.getItem("lms_token")).toBe("tok_123");

    await ChromeSessionCredentialStore.clearCredentials();
    expect(await ChromeSessionCredentialStore.getCredentials()).toBeNull();
  });

  it("supports ephemeral one-time credentials without writing to local storage", async () => {
    ChromeSessionCredentialStore.setEphemeralCredentials({
      studentId: "202399999",
      password: "once",
    });
    expect(ChromeSessionCredentialStore.isEphemeralActive()).toBe(true);
    expect(await ChromeSessionCredentialStore.getCredentials()).toEqual({
      studentId: "202399999",
      password: "once",
    });
    expect(ChromeSessionCredentialStore.consumeEphemeralIfPresent()).toBe(true);
    expect(ChromeSessionCredentialStore.isEphemeralActive()).toBe(false);
    expect(await ChromeSessionCredentialStore.getCredentials()).toBeNull();
  });

  it("stores agent session, stable deviceId, pending refresh requestId, and snapshot timestamps", async () => {
    const dev1 = await ChromeAgentSessionStore.getOrCreateDeviceId();
    const dev2 = await ChromeAgentSessionStore.getOrCreateDeviceId();
    expect(dev1).toBe(dev2);
    expect(dev1.startsWith("ext_")).toBe(true);

    await ChromeAgentSessionStore.saveSession({
      accessToken: "at",
      refreshToken: "rt",
      userId: "u1",
    });
    expect(await ChromeAgentSessionStore.getSession()).toEqual({
      accessToken: "at",
      refreshToken: "rt",
      userId: "u1",
    });

    const r1 = await ChromePendingRefreshStore.getOrCreate("rt");
    const r2 = await ChromePendingRefreshStore.getOrCreate("rt");
    expect(r1).toBe(r2);

    await ChromeSnapshotTimestampStore.setTimestamp("k1", 12345);
    expect(await ChromeSnapshotTimestampStore.getTimestamp("k1")).toBe(12345);
    await ChromeSnapshotTimestampStore.clearAll();
    expect(await ChromeSnapshotTimestampStore.getTimestamp("k1")).toBe(0);
  });

  it("masks studentId cleanly", () => {
    expect(maskStudentId("202301234")).toBe("2023****");
    expect(maskStudentId("")).toBe("");
  });

  it("no-ops maintenance when no agent session is stored", async () => {
    const executeAction = vi.fn();
    await runExtensionMaintenance({ executeAction });
    expect(executeAction).not.toHaveBeenCalled();
  });
});
