// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://starinu.inu.ac.kr/pgm/list.do"}
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanupIdleAgentBrowsers, runAgentBrowserAction } from "../background/agentBrowser";


// --------------------------------------------------------------------------- chrome 모의 객체
function makeChrome(pageUrl = "https://www.inu.ac.kr/inu/1534/subview.do") {
  const listeners: Record<string, ((d: any) => void)[]> = {};
  const ev = (name: string) => ({
    addListener: (fn: any) => {
      (listeners[name] ||= []).push(fn);
    },
    removeListener: (fn: any) => {
      listeners[name] = (listeners[name] || []).filter((f) => f !== fn);
    },
  });
  const fire = (name: string, d: any) => (listeners[name] || []).forEach((fn) => fn(d));
  let url = "about:blank";
  const store: Record<string, any> = {};
  const snapshot = { url: pageUrl, title: "공지", text: "본문", elements: [], dialogs: [], loginWall: false };
  const chromeMock = {
    storage: {
      session: {
        get: vi.fn(async (k: string) => ({ [k]: store[k] })),
        set: vi.fn(async (o: Record<string, any>) => Object.assign(store, o)),
      },
    },
    windows: {
      create: vi.fn(async (opts: any) => {
        url = opts.url;
        setTimeout(() => fire("onCompleted", { tabId: 7, frameId: 0 }), 5);
        return { id: 3, tabs: [{ id: 7 }] };
      }),
      remove: vi.fn(async () => undefined),
    },
    tabs: {
      get: vi.fn(async (id: number) => ({ id, url })),
      create: vi.fn(async (opts: any) => {
        url = opts.url;
        setTimeout(() => fire("onCompleted", { tabId: 7, frameId: 0 }), 5);
        return { id: 7 };
      }),
      remove: vi.fn(async () => undefined),
      update: vi.fn(async (_id: number, o: any) => {
        url = o.url;
        setTimeout(() => {
          fire("onBeforeNavigate", { tabId: 7, frameId: 0 });
          fire("onCompleted", { tabId: 7, frameId: 0 });
        }, 5);
        return {};
      }),
      goBack: vi.fn(),
    },
    webNavigation: {
      onBeforeNavigate: ev("onBeforeNavigate"),
      onCompleted: ev("onCompleted"),
      onErrorOccurred: ev("onErrorOccurred"),
      onHistoryStateUpdated: ev("onHistoryStateUpdated"),
    },
    scripting: {
      executeScript: vi.fn(async (opts: any) => {
        if (opts.func?.name === "snapshotAgentPageInPage") return [{ result: { ...snapshot, url } }];
        if (opts.func?.name === "performAgentOpInPage") return [{ result: { ok: true } }];
        return [{ result: true }];
      }),
    },
  };
  return { chromeMock, store };
}

describe("runAgentBrowserAction", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const deps = { getCredentials: async () => null };

  it("rejects non-INU targets and bad requests", async () => {
    const { chromeMock } = makeChrome();
    vi.stubGlobal("chrome", chromeMock);
    const external = await runAgentBrowserAction(
      { protocol: "BROWSER_ACTION", request: { url: "https://evil.example.com", body: { op: "open", tabKey: "task_1" } } },
      deps,
    );
    expect(external.errorCode).toBe("UNAUTHORIZED_TARGET");
    const bad = await runAgentBrowserAction(
      { protocol: "BROWSER_ACTION", request: { url: "https://www.inu.ac.kr", body: { op: "rm", tabKey: "task_1" } } },
      deps,
    );
    expect(bad.errorCode).toBe("UNSUPPORTED_OP");
  });

  it("opens a page in a background per-task tab and reuses it for clicks", async () => {
    const { chromeMock, store } = makeChrome();
    vi.stubGlobal("chrome", chromeMock);
    const url = "https://www.inu.ac.kr/inu/1534/subview.do";
    const opened = await runAgentBrowserAction(
      { protocol: "BROWSER_ACTION", request: { url, body: { op: "open", tabKey: "task_1" } } },
      deps,
    );
    expect(opened.success).toBe(true);
    expect(chromeMock.tabs.create).toHaveBeenCalledWith(expect.objectContaining({ active: false }));
    expect(chromeMock.windows.create).not.toHaveBeenCalled();
    expect(store.inuAgentBrowserSessions.task_1.tabId).toBe(7);

    const clicked = await runAgentBrowserAction(
      { protocol: "BROWSER_ACTION", request: { url, body: { op: "click", tabKey: "task_1", ref: "e1", approved: true } } },
      deps,
    );
    expect(clicked.success).toBe(true);
    expect(chromeMock.tabs.create).toHaveBeenCalledTimes(1);
    const snapCall = chromeMock.scripting.executeScript.mock.calls.find((c: any[]) => c[0].func?.name === "snapshotAgentPageInPage");
    expect(snapCall?.[0].world).toBe("MAIN");
    const opCall = chromeMock.scripting.executeScript.mock.calls.find((c: any[]) => c[0].func?.name === "performAgentOpInPage");
    expect(opCall?.[0].args).toEqual(["click", "e1", null, null, false, true]);
    expect(opCall?.[0].world).toBe("MAIN");
  });

  it("asks for account linking when a login page appears without credentials", async () => {
    const { chromeMock } = makeChrome();
    vi.stubGlobal("chrome", chromeMock);
    const res = await runAgentBrowserAction(
      {
        protocol: "BROWSER_ACTION",
        request: { url: "https://portal.inu.ac.kr:444/enview/user/login.face", body: { op: "open", tabKey: "task_2" } },
      },
      deps,
    );
    expect(res.success).toBe(false);
    expect(res.errorCode).toBe("AUTH_REQUIRED");
  });

  it("closes idle windows", async () => {
    const { chromeMock, store } = makeChrome();
    vi.stubGlobal("chrome", chromeMock);
    store.inuAgentBrowserSessions = { old: { tabId: 7, windowId: 3, lastUsed: 0 } };
    expect(await cleanupIdleAgentBrowsers(60 * 60 * 1000)).toBe(1);
    expect(chromeMock.windows.remove).toHaveBeenCalledWith(3);
  });

  it("evicts oldest agent tab when exceeding max concurrent tabs", async () => {
    const { chromeMock, store } = makeChrome();
    vi.stubGlobal("chrome", chromeMock);
    const now = Date.now();
    store.inuAgentBrowserSessions = {
      t_old: { tabId: 101, windowId: null, lastUsed: now - 5000 },
      t_mid: { tabId: 102, windowId: null, lastUsed: now - 1000 },
    };
    const res = await runAgentBrowserAction(
      { protocol: "BROWSER_ACTION", request: { url: "https://www.inu.ac.kr", body: { op: "open", tabKey: "t_new" } } },
      deps,
    );
    expect(res.success).toBe(true);
    expect(chromeMock.tabs.remove).toHaveBeenCalledWith(101);
    expect(store.inuAgentBrowserSessions.t_old).toBeUndefined();
    expect(store.inuAgentBrowserSessions.t_new).toBeDefined();
  });
});
