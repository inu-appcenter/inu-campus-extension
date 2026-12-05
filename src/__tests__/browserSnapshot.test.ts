import { afterEach, describe, expect, it, vi } from "vitest";
import { ChromePortalDriver } from "../background/chromePortalDriver";
import { extractPageSnapshotInPage } from "../background/pageSnapshotScript";

describe("Chrome Extension BROWSER_SNAPSHOT", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("extractPageSnapshotInPage redacts PII and filters external links", () => {
    const mockDoc = {
      title: "STARinU  학생역량관리시스템",
      body: {
        innerText:
          "배현준(202001518)님 환영합니다\n모집 중 비교과: AI 데이터 분석 부트캠프\n담당자 연락처: 010-1234-5678\n주민번호: 990101-1234567",
      },
      querySelector: vi.fn().mockReturnValue(null),
      querySelectorAll: vi.fn().mockReturnValue([
        {
          getAttribute: () => "/program/detail.do?id=10",
          textContent: "상세보기",
        },
        {
          getAttribute: () => "https://evil.example.com/ad",
          textContent: "외부 링크",
        },
        {
          getAttribute: () => "javascript:void(0)",
          textContent: "JS 링크",
        },
      ]),
    };

    vi.stubGlobal("window", {
      location: { href: "https://starinu.inu.ac.kr/index.do?paramStart=paramStart" },
    });
    vi.stubGlobal("document", mockDoc);

    const snapshot = extractPageSnapshotInPage();
    expect(snapshot.authRequired).toBe(false);
    expect(snapshot.title).toBe("STARinU 학생역량관리시스템");
    expect(snapshot.text).toContain("AI 데이터 분석 부트캠프");
    expect(snapshot.text).not.toContain("010-1234-5678");
    expect(snapshot.text).not.toContain("990101-1234567");
    expect(snapshot.text).not.toContain("202001518");
    expect(snapshot.text).not.toContain("배현준");
    expect(snapshot.text).toContain("[사용자]님");
    expect(snapshot.text).toContain("[연락처 마스킹]");
    expect(snapshot.text).toContain("[주민등록번호 마스킹]");
    expect(snapshot.links).toEqual([
      {
        text: "상세보기",
        url: "https://starinu.inu.ac.kr/program/detail.do?id=10",
      },
    ]);
  });

  it("extractPageSnapshotInPage extracts text and links from same-origin iframes", () => {
    const iframeDoc = {
      body: { innerText: "모집중: 2026학년도 2학기 비교과 특강" },
      querySelectorAll: vi.fn().mockReturnValue([
        {
          getAttribute: () => "/ptfol/imng/icmpNsbjtPgm/findIcmpNsbjtPgmInfo.do?encSddpbSeq=1",
          textContent: "특강 신청하기",
        },
      ]),
    };
    const mockDoc = {
      title: "STARinU",
      body: { innerText: "상단 메뉴" },
      querySelector: vi.fn().mockReturnValue(null),
      querySelectorAll: vi.fn((selector: string) => {
        if (selector === "iframe") {
          return [{ contentDocument: iframeDoc }];
        }
        return [];
      }),
    };

    vi.stubGlobal("window", {
      location: { href: "https://starinu.inu.ac.kr/menu/redirect.do?url=/ptfol/html/imng_html.do" },
    });
    vi.stubGlobal("document", mockDoc);

    const snapshot = extractPageSnapshotInPage();
    expect(snapshot.text).toContain("모집중: 2026학년도 2학기 비교과 특강");
    expect(snapshot.links).toEqual([
      {
        text: "특강 신청하기",
        url: "https://starinu.inu.ac.kr/ptfol/imng/icmpNsbjtPgm/findIcmpNsbjtPgmInfo.do?encSddpbSeq=1",
      },
    ]);
  });

  it("extractPageSnapshotInPage detects login wall", () => {
    vi.stubGlobal("window", {
      location: { href: "https://portal.inu.ac.kr:444/enview/user/login.face" },
    });
    vi.stubGlobal("document", {
      title: "인천대학교 통합로그인",
      body: { innerText: "아이디 비밀번호 로그인" },
      querySelector: vi.fn().mockReturnValue({ type: "password" }),
      querySelectorAll: vi.fn().mockReturnValue([]),
    });

    const snapshot = extractPageSnapshotInPage();
    expect(snapshot.authRequired).toBe(true);
    expect(snapshot.links).toEqual([]);
  });

  it("ChromePortalDriver.captureBrowserSnapshot captures snapshot and cleans up background tab", async () => {
    let completedHandler: ((details: { tabId: number; frameId: number; url: string }) => void) | null = null;
    const removeTab = vi.fn().mockResolvedValue(undefined);

    vi.stubGlobal("chrome", {
      tabs: {
        create: vi.fn().mockResolvedValue({ id: 77 }),
        remove: removeTab,
        update: vi.fn().mockResolvedValue(undefined),
        onRemoved: {
          addListener: vi.fn(),
          removeListener: vi.fn(),
        },
      },
      webNavigation: {
        onCompleted: {
          addListener: vi.fn((fn) => {
            completedHandler = fn;
          }),
          removeListener: vi.fn(),
        },
      },
      scripting: {
        executeScript: vi.fn().mockResolvedValue([
          {
            result: {
              url: "https://starinu.inu.ac.kr/index.do?paramStart=paramStart",
              title: "STARinU",
              text: "비교과 프로그램 목록",
              links: [],
              authRequired: false,
            },
          },
        ]),
      },
    });

    const driver = new ChromePortalDriver();
    const promise = driver.captureBrowserSnapshot({
      creds: null,
      url: "https://starinu.inu.ac.kr/index.do?paramStart=paramStart",
      goal: "비교과 목록 확인",
      authDomain: "STARINU",
    });

    await new Promise((r) => setTimeout(r, 10));
    expect(completedHandler).not.toBeNull();
    completedHandler!({
      tabId: 77,
      frameId: 0,
      url: "https://starinu.inu.ac.kr/index.do?paramStart=paramStart",
    });

    const res = await promise;
    expect(res.authRequired).toBe(false);
    expect(res.text).toBe("비교과 프로그램 목록");
    expect(removeTab).toHaveBeenCalledWith(77);
  });

  it("ChromePortalDriver.captureBrowserSnapshot returns authRequired when redirected to login without creds", async () => {
    let completedHandler: ((details: { tabId: number; frameId: number; url: string }) => void) | null = null;
    const removeTab = vi.fn().mockResolvedValue(undefined);

    vi.stubGlobal("chrome", {
      tabs: {
        create: vi.fn().mockResolvedValue({ id: 88 }),
        remove: removeTab,
        update: vi.fn().mockResolvedValue(undefined),
        onRemoved: {
          addListener: vi.fn(),
          removeListener: vi.fn(),
        },
      },
      webNavigation: {
        onCompleted: {
          addListener: vi.fn((fn) => {
            completedHandler = fn;
          }),
          removeListener: vi.fn(),
        },
      },
      scripting: {
        executeScript: vi.fn(),
      },
    });

    const driver = new ChromePortalDriver();
    const promise = driver.captureBrowserSnapshot({
      creds: null,
      url: "https://starinu.inu.ac.kr/index.do?paramStart=paramStart",
      authDomain: "STARINU",
    });

    await new Promise((r) => setTimeout(r, 10));
    completedHandler!({
      tabId: 88,
      frameId: 0,
      url: "https://portal.inu.ac.kr:444/enview/user/login.face",
    });

    const res = await promise;
    expect(res.authRequired).toBe(true);
    expect(removeTab).toHaveBeenCalledWith(88);
  });

  it("ChromePortalDriver.captureBrowserSnapshot redirects to PORTAL_LOGIN_URL to establish SSO when creds exist and snapshot reports authRequired", async () => {
    let completedHandler: ((details: { tabId: number; frameId: number; url: string }) => void) | null = null;
    const removeTab = vi.fn().mockResolvedValue(undefined);
    const updateTab = vi.fn().mockResolvedValue(undefined);
    const executeScript = vi
      .fn()
      .mockResolvedValueOnce([
        {
          result: {
            url: "https://starinu.inu.ac.kr/login.do",
            title: "STARinU 로그인",
            text: "",
            links: [],
            authRequired: true,
          },
        },
      ])
      .mockResolvedValueOnce([{ result: undefined }])
      .mockResolvedValueOnce([
        {
          result: {
            url: "https://starinu.inu.ac.kr/index.do?paramStart=paramStart",
            title: "STARinU",
            text: "모집 중인 비교과 목록",
            links: [],
            authRequired: false,
          },
        },
      ]);

    vi.stubGlobal("chrome", {
      tabs: {
        create: vi.fn().mockResolvedValue({ id: 99 }),
        remove: removeTab,
        update: updateTab,
        onRemoved: {
          addListener: vi.fn(),
          removeListener: vi.fn(),
        },
      },
      webNavigation: {
        onCompleted: {
          addListener: vi.fn((fn) => {
            completedHandler = fn;
          }),
          removeListener: vi.fn(),
        },
      },
      scripting: {
        executeScript,
      },
    });

    const driver = new ChromePortalDriver();
    const promise = driver.captureBrowserSnapshot({
      creds: { studentId: "202001518", password: "pw" },
      url: "https://starinu.inu.ac.kr/index.do?paramStart=paramStart",
      authDomain: "STARINU",
    });

    await new Promise((r) => setTimeout(r, 10));
    completedHandler!({
      tabId: 99,
      frameId: 0,
      url: "https://starinu.inu.ac.kr/index.do?paramStart=paramStart",
    });

    await new Promise((r) => setTimeout(r, 1600));
    expect(updateTab).toHaveBeenCalledWith(99, {
      url: "https://portal.inu.ac.kr:444/enview/user/login.face?redirectUrl=https://starinu.inu.ac.kr/common/user/ssoLogin.do?ssoGb=STARlnU",
    });

    completedHandler!({
      tabId: 99,
      frameId: 0,
      url: "https://portal.inu.ac.kr:444/enview/user/login.face?redirectUrl=https://starinu.inu.ac.kr/common/user/ssoLogin.do?ssoGb=STARlnU",
    });
    await new Promise((r) => setTimeout(r, 10));

    completedHandler!({
      tabId: 99,
      frameId: 0,
      url: "https://portal.inu.ac.kr:444/enview/portal/main.face",
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(updateTab).toHaveBeenCalledWith(99, {
      url: "https://starinu.inu.ac.kr/common/user/ssoLogin.do?ssoGb=STARlnU",
    });

    completedHandler!({
      tabId: 99,
      frameId: 0,
      url: "https://starinu.inu.ac.kr/index.do?paramStart=paramStart",
    });

    const res = await promise;
    expect(res.authRequired).toBe(false);
    expect(res.text).toBe("모집 중인 비교과 목록");
    expect(removeTab).toHaveBeenCalledWith(99);
  });
});
