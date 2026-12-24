import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cancelActivePortalScrapes, ChromePortalDriver } from "../background/chromePortalDriver";

describe("cancelActivePortalScrapes", () => {
  const originalChrome = (globalThis as Record<string, unknown>).chrome;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    const removedTabs: number[] = [];
    (globalThis as Record<string, unknown>).chrome = {
      tabs: {
        create: vi.fn(async () => ({ id: 42 })),
        remove: vi.fn(async (id: number) => {
          removedTabs.push(id);
        }),
        update: vi.fn(async () => ({})),
        onRemoved: {
          addListener: vi.fn(),
          removeListener: vi.fn(),
        },
      },
      webNavigation: {
        onCommitted: {
          addListener: vi.fn(),
          removeListener: vi.fn(),
        },
        onCompleted: {
          addListener: vi.fn(),
          removeListener: vi.fn(),
        },
      },
      scripting: {
        executeScript: vi.fn(async () => []),
      },
      cookies: {
        getAll: vi.fn(async () => []),
      },
    };
    globalThis.fetch = vi.fn(async () => ({
      url: "https://portal.inu.ac.kr:444/enview/user/login.face",
    })) as unknown as typeof fetch;
  });

  afterEach(() => {
    (globalThis as Record<string, unknown>).chrome = originalChrome;
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("cancels an inflight captureBrowserSnapshot tab and rejects with ACTION_CANCELLED", async () => {
    const driver = new ChromePortalDriver();
    const promise = driver.captureBrowserSnapshot({
      url: "https://www.inu.ac.kr/inu/index.do",
      authDomain: "NONE",
      creds: null,
    });

    await vi.waitFor(() => {
      const chromeMock = (globalThis as Record<string, any>).chrome;
      expect(chromeMock.tabs.create).toHaveBeenCalledTimes(1);
    });

    const cancelledCount = cancelActivePortalScrapes();
    expect(cancelledCount).toBe(1);

    await expect(promise).rejects.toMatchObject({
      code: "ACTION_CANCELLED",
    });

    const chromeMock = (globalThis as Record<string, any>).chrome;
    expect(chromeMock.tabs.remove).toHaveBeenCalledWith(42);
  });

  it("returns 0 when no scrapes are active", () => {
    expect(cancelActivePortalScrapes()).toBe(0);
  });
});
