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
  type AgentBrowserProgress,
  AGENT_BROWSER_CAPABILITIES,
  AGENT_BROWSER_VIEWER_CAPABILITY,
  clearAgentHighlightInPage,
  highlightAgentTargetInPage,
  isBrowserActionInstruction,
  markAgentWindowInPage,
  performAgentOpInPage,
  runAgentBrowserAction as runSharedAgentBrowserAction,
  setAgentUserControlInPage,
  snapshotAgentPageInPage,
  submitPortalLoginInPage,
} from "@inu-appcenter/inu-action-core";

export { AGENT_BROWSER_CAPABILITIES, AGENT_BROWSER_VIEWER_CAPABILITY, isBrowserActionInstruction };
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
  /** 학생이 넘겨받아 직접 조작 중이면 "user" */
  controller?: "agent" | "user";
  /** 지금 하는 일 (작업 화면 문구) */
  step?: string;
}

/** 에이전트 창 크기(학생이 "실시간 보기"를 누르면 이 크기로 띄운다) */
const VIEW_WIDTH = 460;
const VIEW_HEIGHT = 780;
const VIEWER_HIGHLIGHT_DELAY_MS = 700;
/** 지금 학생이 보고 있는 작업(창이 펼쳐진 tabKey). 서비스 워커 메모리에만 둔다. */
const visibleKeys = new Set<string>();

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
    // 창을 닫는 건 그 창에 이 탭만 있을 때뿐(학생이 탭을 자기 창으로 옮겼으면 탭만 닫는다)
    if (session.windowId != null) {
      const tabs = await chrome.tabs.query({ windowId: session.windowId }).catch(() => [] as chrome.tabs.Tab[]);
      if (tabs.length === 1 && tabs[0].id === session.tabId) {
        await chrome.windows.remove(session.windowId);
        return;
      }
    }
    await chrome.tabs.remove(session.tabId);
  } catch {
    // 이미 닫힘
  }
}

/** 오래 쓰지 않은 에이전트 창을 닫는다 (알람에서 주기적으로 호출). */
export async function cleanupIdleAgentBrowsers(now = Date.now()): Promise<number> {
  const sessions = await loadSessions();
  let closed = 0;
  for (const [key, session] of Object.entries(sessions)) {
    const userHasIt = session.controller === "user";
    if ((!userHasIt && now - session.lastUsed > IDLE_CLOSE_MS) || !(await tabExists(session.tabId))) {
      visibleKeys.delete(key);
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
  highlight: { func: highlightAgentTargetInPage, main: false },
  clearHighlight: { func: clearAgentHighlightInPage, main: false },
  // 알림창 가로채기(dialogHook)가 MAIN world에 있으므로 같은 세계에 표시를 둔다
  setUserControl: { func: setAgentUserControlInPage, main: true },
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

    // 평소에는 비활성 탭에서 일한다. 학생이 "실시간 보기"를 누르면 그때 이 탭을 작은 별도 창으로 옮긴다.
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
    sessions[tabKey] = { tabId, windowId: null, lastUsed: Date.now(), controller: "agent" };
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

// --------------------------------------------------------------------------- 작업 화면 보기
/** 웹(에이전트 화면)에 알리는 작업 화면 상태. 화면 자체가 아니라 상태만 보낸다. */
export interface AgentBrowserViewState {
  taskId: string;
  visible: boolean;
  controller: "agent" | "user";
  url?: string;
  title?: string;
  step?: string;
  closed: boolean;
}

async function windowHolds(windowId: number, tabId: number): Promise<boolean> {
  try {
    return (await chrome.tabs.get(tabId)).windowId === windowId;
  } catch {
    return false;
  }
}

async function updateSession(tabKey: string, patch: Partial<AgentBrowserSession>): Promise<AgentBrowserSession | null> {
  const sessions = await loadSessions();
  if (!sessions[tabKey]) return null;
  sessions[tabKey] = { ...sessions[tabKey], ...patch };
  await saveSessions(sessions);
  return sessions[tabKey];
}

export async function getAgentBrowserViewState(tabKey: string): Promise<AgentBrowserViewState> {
  const s = (await loadSessions())[tabKey];
  if (!s || !(await tabExists(s.tabId))) {
    visibleKeys.delete(tabKey);
    return { taskId: tabKey, visible: false, controller: "agent", closed: true };
  }
  let url = "";
  let title = "";
  try {
    const tab = await chrome.tabs.get(s.tabId);
    url = tab.url || "";
    title = tab.title || "";
  } catch {
    // 무시
  }
  let visible = visibleKeys.has(tabKey);
  if (s.windowId != null && (await windowHolds(s.windowId, s.tabId))) {
    try {
      const win = await chrome.windows.get(s.windowId);
      visible = win.state !== "minimized";
      if (visible) visibleKeys.add(tabKey);
      else visibleKeys.delete(tabKey);
    } catch {
      visible = false;
    }
  }
  return { taskId: tabKey, visible, controller: s.controller === "user" ? "user" : "agent", url, title, step: s.step, closed: false };
}

/** 에이전트 창을 학생 화면에 띄운다. */
export async function showAgentBrowser(tabKey: string): Promise<boolean> {
  const s = (await loadSessions())[tabKey];
  if (!s || !(await tabExists(s.tabId))) return false;
  // 학생 창 오른쪽 위에 작게 띄운다
  const current = await chrome.windows.getLastFocused().catch(() => null);
  const left = current?.left != null && current.width ? Math.max(0, current.left + current.width - VIEW_WIDTH - 16) : undefined;
  const top = current?.top != null ? current.top + 72 : undefined;
  try {
    if (s.windowId != null && (await windowHolds(s.windowId, s.tabId))) {
      await chrome.windows.update(s.windowId, { state: "normal" });
      await chrome.windows.update(s.windowId, { focused: true, width: VIEW_WIDTH, height: VIEW_HEIGHT, left, top });
    } else {
      // 처음 보는 경우: 숨은 탭을 작은 별도 창으로 옮긴다(같은 탭이라 다시 불러오지 않음)
      const win = await chrome.windows.create({
        tabId: s.tabId,
        type: "popup",
        focused: true,
        width: VIEW_WIDTH,
        height: VIEW_HEIGHT,
        left,
        top,
      });
      if (win?.id == null) return false;
      await updateSession(tabKey, { windowId: win.id });
    }
    visibleKeys.add(tabKey);
    return true;
  } catch {
    return false;
  }
}

/** 에이전트 창을 다시 내린다(최소화). 학생이 넘겨받은 상태였으면 돌려준다. */
export async function hideAgentBrowser(tabKey: string): Promise<boolean> {
  const s = (await loadSessions())[tabKey];
  if (!s) return false;
  if (s.controller === "user") await setAgentBrowserController(tabKey, "agent");
  visibleKeys.delete(tabKey);
  try {
    if (s.windowId != null && (await windowHolds(s.windowId, s.tabId))) {
      await chrome.windows.update(s.windowId, { state: "minimized" });
    }
    return true;
  } catch {
    return false;
  }
}

async function applyUserControlFlag(tabId: number, on: boolean): Promise<void> {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func: setAgentUserControlInPage, args: [on] });
  } catch {
    // 학교 밖 페이지 등: 무시
  }
}

/** 넘겨받기("user") / 돌려주기("agent"). 학생이 조작하는 동안 에이전트 지시는 USER_IN_CONTROL로 거절된다. */
export async function setAgentBrowserController(tabKey: string, controller: "agent" | "user"): Promise<boolean> {
  const s = await updateSession(tabKey, { controller, lastUsed: Date.now(), ...(controller === "user" ? { step: "" } : {}) });
  if (!s || !(await tabExists(s.tabId))) return false;
  await applyUserControlFlag(s.tabId, controller === "user");
  if (controller === "user") await showAgentBrowser(tabKey);
  return true;
}

/** 승인 대상 요소를 에이전트 창에서 강조한다. */
export async function highlightAgentBrowserTarget(tabKey: string, ref: string, label?: string): Promise<boolean> {
  try {
    return Boolean(await chromeAgentBrowserDriver.runScript(tabKey, "highlight", [ref, label ?? null], "none"));
  } catch {
    return false;
  }
}

/** 학생이 넘겨받은 동안 새 페이지마다 알림창을 가로채지 않게 표시를 다시 심는다. */
export async function reapplyUserControlOnNavigation(tabId: number): Promise<void> {
  const sessions = await loadSessions();
  const owned = Object.values(sessions).find((s) => s.tabId === tabId && s.controller === "user");
  if (owned) await applyUserControlFlag(tabId, true);
}

async function isUserInControl(tabKey: string): Promise<boolean> {
  return (await loadSessions())[tabKey]?.controller === "user";
}

const OP_TEXT: Record<string, string> = {
  open: "페이지를 여는 중",
  click: "누르는 중",
  type: "입력하는 중",
  select: "고르는 중",
  back: "이전 페이지로 가는 중",
  read: "화면을 다시 확인하는 중",
};

function isLmsLoginUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.hostname === "lms.inu.ac.kr" && parsed.pathname.includes("/login");
  } catch {
    return false;
  }
}

function submitLmsLoginInPage(studentId: string, password: string): boolean {
  const idInput = document.querySelector<HTMLInputElement>(
    '#input-username, input[name="username"], input#username',
  );
  const pwInput = document.querySelector<HTMLInputElement>(
    '#input-password, input[name="password"], input#password',
  );
  if (!idInput || !pwInput) return false;
  idInput.value = studentId;
  idInput.dispatchEvent(new Event("input", { bubbles: true }));
  idInput.dispatchEvent(new Event("change", { bubbles: true }));
  pwInput.value = password;
  pwInput.dispatchEvent(new Event("input", { bubbles: true }));
  pwInput.dispatchEvent(new Event("change", { bubbles: true }));

  const form = idInput.closest("form") || pwInput.closest("form");
  const submitBtn = document.querySelector<HTMLElement>(
    'button[type="submit"], input[type="submit"], .btn-login',
  );
  if (submitBtn) {
    submitBtn.click();
    return true;
  }
  if (form) {
    form.submit();
    return true;
  }
  return false;
}

async function tryLmsAutoLogin(tabKey: string, deps: AgentBrowserDeps): Promise<boolean> {
  const s = (await loadSessions())[tabKey];
  if (!s || !(await tabExists(s.tabId))) return false;
  const creds = await deps.getCredentials?.();
  if (!creds?.studentId || !creds?.password) return false;
  const current = await chromeAgentBrowserDriver.currentUrl(tabKey).catch(() => "");
  if (!isLmsLoginUrl(current)) return false;

  const submitted = await runAndWait(
    s.tabId,
    async () => {
      const res = await chrome.scripting.executeScript({
        target: { tabId: s.tabId },
        world: "MAIN",
        func: submitLmsLoginInPage,
        args: [creds.studentId, creds.password],
      });
      return Boolean(res[0]?.result);
    },
    "expected",
  ).catch(() => false);
  if (!submitted) return false;

  const afterUrl = await chromeAgentBrowserDriver.currentUrl(tabKey).catch(() => "");
  return Boolean(afterUrl && !isLmsLoginUrl(afterUrl));
}

function recordProgress(event: AgentBrowserProgress): void {
  if (event.phase === "start") {
    void updateSession(event.tabKey, { step: event.label || OP_TEXT[event.op] || "" });
    return;
  }
  void updateSession(event.tabKey, { step: "" });
}

/** BROWSER_ACTION 지시를 Chrome 에이전트 창에서 실행한다. */
export async function runAgentBrowserAction(
  instruction: unknown,
  deps: AgentBrowserDeps,
): Promise<AgentBrowserResult> {
  const body = (instruction as { request?: { body?: { tabKey?: string } } } | null)?.request?.body;
  const tabKey = body?.tabKey;
  const runOnce = () =>
    runSharedAgentBrowserAction(instruction, chromeAgentBrowserDriver, {
      isUserInControl,
      onProgress: recordProgress,
      highlightDelayMs: () => (tabKey && visibleKeys.has(tabKey) ? VIEWER_HIGHLIGHT_DELAY_MS : 0),
      ...deps,
    });

  try {
    const result = await runOnce();
    if (tabKey) {
      const landedUrl = String((result.data as { url?: unknown } | undefined)?.url || "");
      const needsLmsLogin =
        isLmsLoginUrl(landedUrl) ||
        (result.errorCode === "AUTH_REQUIRED" &&
          isLmsLoginUrl(await chromeAgentBrowserDriver.currentUrl(tabKey).catch(() => "")));
      if (needsLmsLogin && (await tryLmsAutoLogin(tabKey, deps))) {
        return await runOnce();
      }
    }
    return result;
  } finally {
    if (tabKey) {
      void updateSession(tabKey, { step: "" });
    }
  }
}
