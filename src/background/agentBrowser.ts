/**
 * 에이전트 브라우저 (BROWSER_ACTION 프로토콜) — Chrome 숨은 탭 드라이버.
 *
 * 흐름(대상 검사, 자동 로그인, 클릭·입력·선택·뒤로)과 페이지 스크립트는 @inu-appcenter/inu-action-core의
 * 공용 코드를 쓰고, 여기서는 작업(tabKey)마다 숨은 탭을 만들고 이동·스크립트 실행을 기다리는 부분만 구현한다.
 * 앱(React Native)은 같은 인터페이스를 숨은 웹뷰로 구현한다.
 *
 * - 페이지 알림창(alert/confirm)은 dialogHook이 가로채 기록하고, 결과 스냅샷의 dialogs로 돌려준다.
 * - 쓰지 않는 탭은 일정 시간 뒤 닫는다.
 */
import {
  type AgentBrowserDeps,
  type AgentBrowserPageDriver,
  type AgentBrowserResult,
  type AgentNavigationWait,
  type AgentPageScriptMap,
  type AgentPageScriptName,
  AGENT_BROWSER_CAPABILITIES,
  isBrowserActionInstruction,
  markAgentWindowInPage,
  performAgentOpInPage,
  runAgentBrowserAction as runSharedAgentBrowserAction,
  snapshotAgentPageInPage,
  submitPortalLoginInPage,
} from "@inu-appcenter/inu-action-core";

export { AGENT_BROWSER_CAPABILITIES, isBrowserActionInstruction };
export type { AgentBrowserDeps, AgentBrowserResult };

export const AGENT_BROWSER_CLEANUP_ALARM = "inuAgentBrowserCleanup";
const SESSIONS_STORAGE_KEY = "inuAgentBrowserSessions";
const IDLE_CLOSE_MS = 8 * 60 * 1000;
const MAX_AGENT_TABS = 2;
const NAV_TIMEOUT_MS = 20_000;
const NAV_START_GRACE_MS = 1_000;
const RENDER_SETTLE_MS = 800;
const BOOTSTRAP_URL = "https://www.inu.ac.kr/robots.txt"; // 같은 사이트(inu.ac.kr)의 가벼운 문서: 창 표식을 먼저 심는다

interface AgentBrowserSession {
  tabId: number;
  windowId: number | null;
  lastUsed: number;
}

// --------------------------------------------------------------------------- 세션 저장
async function loadSessions(): Promise<Record<string, AgentBrowserSession>> {
  try {
    const stored = await chrome.storage.session.get(SESSIONS_STORAGE_KEY);
    return (stored?.[SESSIONS_STORAGE_KEY] as Record<string, AgentBrowserSession>) || {};
  } catch {
    return {};
  }
}

async function saveSessions(sessions: Record<string, AgentBrowserSession>): Promise<void> {
  try {
    await chrome.storage.session.set({ [SESSIONS_STORAGE_KEY]: sessions });
  } catch {
    // 무시
  }
}

async function tabExists(tabId: number): Promise<boolean> {
  try {
    const tab = await chrome.tabs.get(tabId);
    return Boolean(tab && tab.id === tabId);
  } catch {
    return false;
  }
}

async function closeSession(session: AgentBrowserSession): Promise<void> {
  try {
    if (session.windowId != null) await chrome.windows.remove(session.windowId);
    else await chrome.tabs.remove(session.tabId);
  } catch {
    // 이미 닫힘
  }
}

/** 오래 쓰지 않은 에이전트 창을 닫는다 (알람에서 주기적으로 호출). */
export async function cleanupIdleAgentBrowsers(now = Date.now()): Promise<number> {
  const sessions = await loadSessions();
  let closed = 0;
  for (const [key, session] of Object.entries(sessions)) {
    if (now - session.lastUsed > IDLE_CLOSE_MS || !(await tabExists(session.tabId))) {
      await closeSession(session);
      delete sessions[key];
      closed += 1;
    }
  }
  if (closed) await saveSessions(sessions);
  return closed;
}

// --------------------------------------------------------------------------- 탐색 대기
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * trigger를 실행하고, 그로 인해 페이지 이동이 시작되면 로딩 완료까지 기다린다.
 * wait="maybe"면 잠깐(NAV_START_GRACE_MS) 지켜보다가 이동이 없으면 화면 갱신만 기다린다.
 */
async function runAndWait<T>(tabId: number, trigger: () => Promise<T>, wait: AgentNavigationWait): Promise<T> {
  let started = false;
  let resolveCompleted: () => void = () => {};
  const completedPromise = new Promise<void>((resolve) => {
    resolveCompleted = resolve;
  });

  const onBefore = (d: chrome.webNavigation.WebNavigationParentedCallbackDetails) => {
    if (d.tabId === tabId && d.frameId === 0) started = true;
  };
  const onDone = (d: chrome.webNavigation.WebNavigationFramedCallbackDetails) => {
    if (d.tabId === tabId && d.frameId === 0) resolveCompleted();
  };
  chrome.webNavigation.onBeforeNavigate.addListener(onBefore);
  chrome.webNavigation.onCompleted.addListener(onDone);
  chrome.webNavigation.onErrorOccurred.addListener(onDone);

  try {
    const result = await trigger();
    if (wait === "none") return result;
    if (wait === "maybe") {
      const until = Date.now() + NAV_START_GRACE_MS;
      while (!started && Date.now() < until) await delay(100);
    }
    if (wait === "expected" || started) {
      await Promise.race([completedPromise, delay(NAV_TIMEOUT_MS)]);
    }
    await delay(RENDER_SETTLE_MS);
    return result;
  } finally {
    chrome.webNavigation.onBeforeNavigate.removeListener(onBefore);
    chrome.webNavigation.onCompleted.removeListener(onDone);
    chrome.webNavigation.onErrorOccurred.removeListener(onDone);
  }
}

// 공용 스크립트 이름 → 페이지에서 실행할 함수와 실행 세계(MAIN이면 페이지 스크립트의 이벤트 핸들러가 반응)
const PAGE_SCRIPTS: Record<AgentPageScriptName, { func: (...args: any[]) => unknown; main: boolean }> = {
  snapshot: { func: snapshotAgentPageInPage, main: true },
  performOp: { func: performAgentOpInPage, main: true },
  submitPortalLogin: { func: submitPortalLoginInPage, main: true },
};

async function sessionTab(tabKey: string): Promise<number> {
  const s = (await loadSessions())[tabKey];
  if (!s) throw new Error("에이전트 브라우저 탭이 없습니다.");
  return s.tabId;
}

/** Chrome 숨은 탭으로 구현한 공용 에이전트 브라우저 드라이버. */
export const chromeAgentBrowserDriver: AgentBrowserPageDriver = {
  async hasPage(tabKey) {
    const s = (await loadSessions())[tabKey];
    return Boolean(s && (await tabExists(s.tabId)));
  },

  async createPage(tabKey) {
    await cleanupIdleAgentBrowsers();
    const existing = await loadSessions();
    const others = Object.entries(existing)
      .filter(([k]) => k !== tabKey)
      .sort((a, b) => a[1].lastUsed - b[1].lastUsed);
    while (others.length >= MAX_AGENT_TABS) {
      const oldest = others.shift();
      if (!oldest) break;
      await closeSession(oldest[1]);
      delete existing[oldest[0]];
    }
    await saveSessions(existing);

    const tab = await chrome.tabs.create({ url: BOOTSTRAP_URL, active: false });
    if (tab.id === undefined) throw new Error("에이전트 브라우저 탭을 만들지 못했습니다.");
    const tabId = tab.id;
    await runAndWait(tabId, async () => undefined, "expected").catch(() => undefined);
    try {
      // 표식이 있어야 dialogHook이 이 탭에서만 알림창을 가로챈다
      await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func: markAgentWindowInPage });
    } catch {
      // 표식을 못 심어도 조작은 가능 (알림창 가로채기만 빠짐)
    }
    const sessions = await loadSessions();
    sessions[tabKey] = { tabId, windowId: null, lastUsed: Date.now() };
    await saveSessions(sessions);
  },

  async navigate(tabKey, url) {
    const tabId = await sessionTab(tabKey);
    await runAndWait(tabId, () => chrome.tabs.update(tabId, { url }), "expected");
  },

  async goBack(tabKey) {
    const tabId = await sessionTab(tabKey);
    await runAndWait(tabId, () => chrome.tabs.goBack(tabId), "expected");
  },

  async currentUrl(tabKey) {
    try {
      return (await chrome.tabs.get(await sessionTab(tabKey))).url || "";
    } catch {
      return "";
    }
  },

  runScript: (async <K extends AgentPageScriptName>(
    tabKey: string,
    name: K,
    args: AgentPageScriptMap[K]["args"],
    wait: AgentNavigationWait,
  ) => {
    const tabId = await sessionTab(tabKey);
    const { func, main } = PAGE_SCRIPTS[name];
    const results = await runAndWait(
      tabId,
      () =>
        chrome.scripting.executeScript({
          target: { tabId },
          ...(main ? { world: "MAIN" as const } : {}),
          func: func as (...a: unknown[]) => unknown,
          args: args as unknown[],
        }),
      wait,
    );
    return results?.[0]?.result as AgentPageScriptMap[K]["result"] | undefined;
  }) as AgentBrowserPageDriver["runScript"],

  async touch(tabKey) {
    const sessions = await loadSessions();
    if (sessions[tabKey]) {
      sessions[tabKey] = { ...sessions[tabKey], lastUsed: Date.now() };
      await saveSessions(sessions);
    }
  },
};

/** BROWSER_ACTION 지시를 Chrome 숨은 탭에서 실행한다. */
export function runAgentBrowserAction(instruction: unknown, deps: AgentBrowserDeps): Promise<AgentBrowserResult> {
  return runSharedAgentBrowserAction(instruction, chromeAgentBrowserDriver, deps);
}
