// @vitest-environment jsdom
// @vitest-environment-options {"url": "https://starinu.inu.ac.kr/pgm/list.do"}
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { performAgentOpInPage, snapshotAgentPageInPage } from "../background/agentPageScripts";
import { cleanupIdleAgentBrowsers, runAgentBrowserAction } from "../background/agentBrowser";

const PAGE = `
<header class="main-header"><nav><a href="/inu/651/subview.do">학사일정</a></nav></header>
<div id="contents">
  <p>비교과 프로그램 목록입니다. 원하는 프로그램을 검색하고 신청하세요.</p>
  <p>문의: 010-1234-5678 / 학번 202012345</p>
  <form id="f" action="/search.do" method="get">
    <select name="cate" aria-label="분류"><option value="all">전체</option><option value="lead">리더십</option></select>
    <input name="kwd" placeholder="검색어">
    <input type="password" name="pw">
    <button type="submit">검색</button>
  </form>
  <a href="/pgm/1.do" target="_blank">리더십 특강</a>
  <a href="https://evil.example.com">외부</a>
  <span onclick="window.__clicked = (window.__clicked||0)+1">신청하기</span>
</div>`;

describe("agent page scripts", () => {
  beforeEach(() => {
    document.title = "STARinU 비교과";
    document.body.innerHTML = PAGE;
    window.name = "";
    // jsdom은 인라인 onclick을 실행하지 않으므로 같은 동작을 리스너로 붙인다
    document.querySelector("span[onclick]")!.addEventListener("click", () => {
      (window as any).__clicked = ((window as any).__clicked || 0) + 1;
    });
  });

  it("numbers interactive elements with main content first and skips external links", () => {
    const snap = snapshotAgentPageInPage();
    const names = snap.elements.map((e) => `${e.ref}:${e.kind}:${e.name}`);
    expect(names).toEqual([
      "e1:select:분류",
      "e2:input:검색어",
      "e3:password:비밀번호",
      "e4:button:검색",
      "e5:link:리더십 특강",
      "e6:button:신청하기",
      "e7:link:학사일정",
    ]);
    expect(snap.elements[6].nav).toBe(true);
    expect(snap.elements[3].submit).toBe(true);
    expect(snap.elements[3].formMethod).toBe("GET");
    expect(document.querySelector('[data-inu-ref="e5"]')?.textContent).toBe("리더십 특강");
    // 메뉴 글자는 본문에서 빠지고, 개인정보는 가린다
    expect(snap.text).toContain("비교과 프로그램 목록입니다");
    expect(snap.text).not.toContain("학사일정");
    expect(snap.text).not.toContain("010-1234-5678");
    expect(snap.text).not.toContain("202012345");
    expect(snap.loginWall).toBe(false);
  });

  it("reads and clears page dialogs recorded in window.name", () => {
    window.name = 'inu-agent-browser|["알림: 신청되었습니다."]';
    const snap = snapshotAgentPageInPage();
    expect(snap.dialogs).toEqual(["알림: 신청되었습니다."]);
    expect(window.name).toBe("inu-agent-browser");
  });

  it("types, selects and clicks by ref", () => {
    snapshotAgentPageInPage();
    expect(performAgentOpInPage("select", "e1", null, "리더십", false, false).ok).toBe(true);
    expect((document.querySelector("select") as HTMLSelectElement).value).toBe("lead");

    const typed = performAgentOpInPage("type", "e2", "특강", null, false, false);
    expect(typed.ok).toBe(true);
    expect((document.querySelector('input[name="kwd"]') as HTMLInputElement).value).toBe("특강");

    expect(performAgentOpInPage("type", "e3", "secret", null, false, false).errorCode).toBe("BLOCKED");

    expect(performAgentOpInPage("click", "e6", null, null, false, true).ok).toBe(true);
    expect((window as any).__clicked).toBe(1);
    expect((window as any).__inuConfirmAnswer).toBe(true);

    performAgentOpInPage("click", "e5", null, null, false, false);
    expect((document.querySelector('a[href="/pgm/1.do"]') as HTMLAnchorElement).target).toBe("_self");
  });

  it("includes consent checkboxes hidden behind a styled label and toggles them", () => {
    document.body.innerHTML = `
      <div id="contents">
        <label class="check"><input type="checkbox" id="pinfoChk" name="pinfoUseYn" value="Y" style="display:none"><span class="ico"></span><span>개인정보 이용약관 동의서에 동의합니다.</span></label>
        <label style="display:none"><input type="checkbox" name="hiddenOpt" style="display:none">숨은 항목</label>
        <a href="#" id="survSaveBtn">신청</a>
      </div>`;
    const snap = snapshotAgentPageInPage();
    expect(snap.elements.map((e) => `${e.ref}:${e.kind}:${e.name}`)).toEqual([
      "e1:checkbox:개인정보 이용약관 동의서에 동의합니다.",
      "e2:link:신청",
    ]);
    expect(performAgentOpInPage("click", "e1", null, null, false, false).ok).toBe(true);
    expect((document.getElementById("pinfoChk") as HTMLInputElement).checked).toBe(true);
  });

  it("reports stale refs", () => {
    snapshotAgentPageInPage();
    const res = performAgentOpInPage("click", "e99", null, null, false, false);
    expect(res).toMatchObject({ ok: false, errorCode: "STALE_REF" });
  });

  it("detects portal login walls", () => {
    document.title = "인천대학교 통합로그인";
    document.body.innerHTML = '<form><input name="id"><input type="password"><button>로그인</button></form>';
    expect(snapshotAgentPageInPage().loginWall).toBe(true);
  });
});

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
});
