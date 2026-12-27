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
  submitLibraryLoginInPage,
  submitLmsLoginInPage,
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

/** 에이전트 창 크기(PC 비율). 현재 브라우저 창 크기 기준으로 클램핑해 띄운다. */
const VIEW_WIDTH = 1040;
const VIEW_HEIGHT = 780;
const VIEW_MIN_WIDTH = 840;
const VIEW_MIN_HEIGHT = 680;
const VIEWER_HIGHLIGHT_DELAY_MS = 700;
/** 지금 학생이 보고 있는 작업(창이 펼쳐진 tabKey). 서비스 워커 메모리에만 둔다. */
const visibleKeys = new Set<string>();

type ViewerStateListener = (state: AgentBrowserViewState) => void;
let viewerStateListener: ViewerStateListener | null = null;

/** 백그라운드가 뷰어 상태 변화를 웹 탭에 브로드캐스트할 리스너를 등록한다. */
export function setAgentBrowserStateListener(listener: ViewerStateListener | null): void {
  viewerStateListener = listener;
}

function emitViewerState(tabKey: string): void {
  if (!viewerStateListener) return;
  void getAgentBrowserViewState(tabKey).then((state) => {
    viewerStateListener?.(state);
  });
}

function computeViewerBounds(current: chrome.windows.Window | null): {
  width: number;
  height: number;
  left?: number;
  top?: number;
} {
  const maxW = current?.width && current.width > 0 ? Math.max(480, current.width - 48) : VIEW_WIDTH;
  const maxH = current?.height && current.height > 0 ? Math.max(480, current.height - 64) : VIEW_HEIGHT;
  const width = Math.min(maxW, Math.max(Math.min(VIEW_MIN_WIDTH, maxW), VIEW_WIDTH));
  const height = Math.min(maxH, Math.max(Math.min(VIEW_MIN_HEIGHT, maxH), VIEW_HEIGHT));
  const left =
    current?.left != null && current.width != null
      ? Math.max(0, current.left + Math.round((current.width - width) / 2))
      : undefined;
  const top =
    current?.top != null && current.height != null
      ? Math.max(0, current.top + Math.max(24, Math.round((current.height - height) / 2)))
      : undefined;
  return { width, height, left, top };
}

/**
 * ISOLATED world에 Shadow DOM 기반 입력 차단 오버레이와 플로팅 컨트롤 바를 주입/갱신한다.
 * - `data-inu-agent-overlay` 속성을 쓰지 않아 `clearAgentHighlightInPage`가 지우지 않는다.
 * - Shadow DOM 안에 격리되어 학교 페이지 CSS나 스냅샷 DOM에 영향을 주지 않는다.
 */
function syncViewerOverlayInPage(opts: {
  visible: boolean;
  taskId: string;
  controller: "agent" | "user";
  step: string;
}): boolean {
  const HOST_ID = "inu-agent-viewer-host";
  const win = window as unknown as Record<string, unknown>;
  const prevCleanup = win.__inuViewerGuardCleanup;
  if (typeof prevCleanup === "function") {
    try {
      prevCleanup();
    } catch {
      // 무시
    }
    win.__inuViewerGuardCleanup = null;
  }

  const existing = document.getElementById(HOST_ID);
  if (!opts.visible) {
    if (existing) existing.remove();
    return true;
  }

  let host = existing;
  if (!host) {
    host = document.createElement("div");
    host.id = HOST_ID;
    host.setAttribute("data-inu-agent-viewer", "1");
    host.setAttribute("aria-hidden", "true");
    document.documentElement.appendChild(host);
  }

  const shadow = host.shadowRoot || host.attachShadow({ mode: "open" });
  while (shadow.firstChild) shadow.removeChild(shadow.firstChild);

  const isAgent = opts.controller === "agent";

  const style = document.createElement("style");
  style.textContent = `
    :host { all: initial; }
    .guard {
      position: fixed;
      inset: 0;
      z-index: 2147483646;
      background: rgba(15, 23, 42, 0.05);
      pointer-events: auto;
      cursor: not-allowed;
    }
    .bar {
      position: fixed;
      top: 12px;
      ${isAgent ? "left: 50%; transform: translateX(-50%);" : "right: 12px;"}
      z-index: 2147483647;
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 8px 10px 8px 12px;
      border-radius: 12px;
      background: #191F28;
      color: #FFFFFF;
      font-family: -apple-system, BlinkMacSystemFont, "Pretendard", "Segoe UI", sans-serif;
      font-size: 13px;
      line-height: 1.3;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.24);
      pointer-events: auto;
      max-width: calc(100vw - 24px);
    }
    .badge {
      padding: 3px 8px;
      border-radius: 6px;
      font-size: 12px;
      font-weight: 700;
      white-space: nowrap;
      background: ${isAgent ? "#1E3A5F" : "#5C3A00"};
      color: ${isAgent ? "#CFE2FF" : "#FFD59A"};
    }
    .step {
      color: #D1D6DB;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 240px;
    }
    button {
      all: unset;
      cursor: pointer;
      padding: 6px 12px;
      border-radius: 8px;
      font-size: 12px;
      font-weight: 700;
      white-space: nowrap;
    }
    .primary {
      background: #01499B;
      color: #FFFFFF;
    }
    .primary:hover { background: #0158BC; }
    .close {
      background: rgba(255, 255, 255, 0.12);
      color: #E5E8EB;
    }
    .close:hover { background: rgba(255, 255, 255, 0.2); }
  `;
  shadow.appendChild(style);

  if (isAgent) {
    const guard = document.createElement("div");
    guard.className = "guard";
    const stopEvent = (ev: Event) => {
      ev.preventDefault();
      ev.stopPropagation();
    };
    guard.addEventListener("pointerdown", stopEvent, true);
    guard.addEventListener("mousedown", stopEvent, true);
    guard.addEventListener("click", stopEvent, true);
    guard.addEventListener("wheel", stopEvent, { passive: false, capture: true });
    shadow.appendChild(guard);

    const blockKey = (ev: KeyboardEvent) => {
      const target = ev.target as Node | null;
      if (target && host!.contains(target)) return;
      ev.preventDefault();
      ev.stopPropagation();
    };
    window.addEventListener("keydown", blockKey, true);
    window.addEventListener("keypress", blockKey, true);
    window.addEventListener("keyup", blockKey, true);
    win.__inuViewerGuardCleanup = () => {
      window.removeEventListener("keydown", blockKey, true);
      window.removeEventListener("keypress", blockKey, true);
      window.removeEventListener("keyup", blockKey, true);
    };
  }

  const bar = document.createElement("div");
  bar.className = "bar";

  const badge = document.createElement("span");
  badge.className = "badge";
  badge.textContent = isAgent ? "에이전트 조작 중" : "직접 조작 중";
  bar.appendChild(badge);

  if (isAgent && opts.step) {
    const step = document.createElement("span");
    step.className = "step";
    step.textContent = opts.step;
    bar.appendChild(step);
  }

  const actionBtn = document.createElement("button");
  actionBtn.className = "primary";
  actionBtn.textContent = isAgent ? "직접 관리" : "태스크 계속";
  actionBtn.addEventListener("click", () => {
    void chrome.runtime.sendMessage({
      type: "agentBrowserViewer",
      payload: {
        action: "control",
        taskId: opts.taskId,
        controller: isAgent ? "user" : "agent",
      },
    });
  });
  bar.appendChild(actionBtn);

  const closeBtn = document.createElement("button");
  closeBtn.className = "close";
  closeBtn.textContent = "닫기";
  closeBtn.addEventListener("click", () => {
    void chrome.runtime.sendMessage({
      type: "agentBrowserViewer",
      payload: { action: "hide", taskId: opts.taskId },
    });
  });
  bar.appendChild(closeBtn);

  shadow.appendChild(bar);
  return true;
}

async function applyViewerOverlay(
  tabId: number,
  opts: { visible: boolean; taskId: string; controller: "agent" | "user"; step: string },
): Promise<void> {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      func: syncViewerOverlayInPage,
      args: [opts],
    });
  } catch {
    // 학교 밖 페이지 등: 무시
  }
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
  submitLmsLogin: { func: submitLmsLoginInPage, main: true },
  submitLibraryLogin: { func: submitLibraryLoginInPage, main: true },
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
  const current = await chrome.windows.getLastFocused().catch(() => null);
  const { width, height, left, top } = computeViewerBounds(current);
  try {
    if (s.windowId != null && (await windowHolds(s.windowId, s.tabId))) {
      await chrome.windows.update(s.windowId, { state: "normal" });
      await chrome.windows.update(s.windowId, { focused: true, width, height, left, top });
    } else {
      // 처음 보는 경우: 숨은 탭을 PC 비율 별도 창으로 옮긴다(같은 탭이라 다시 불러오지 않음)
      const win = await chrome.windows.create({
        tabId: s.tabId,
        type: "popup",
        focused: true,
        width,
        height,
        left,
        top,
      });
      if (win?.id == null) return false;
      await updateSession(tabKey, { windowId: win.id });
    }
    visibleKeys.add(tabKey);
    await applyViewerOverlay(s.tabId, {
      visible: true,
      taskId: tabKey,
      controller: s.controller === "user" ? "user" : "agent",
      step: s.step || "",
    });
    emitViewerState(tabKey);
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
  await applyViewerOverlay(s.tabId, {
    visible: false,
    taskId: tabKey,
    controller: "agent",
    step: "",
  });
  try {
    if (s.windowId != null && (await windowHolds(s.windowId, s.tabId))) {
      await chrome.windows.update(s.windowId, { state: "minimized" });
    }
    emitViewerState(tabKey);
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
  if (controller === "user") {
    await showAgentBrowser(tabKey);
  } else {
    if (visibleKeys.has(tabKey)) {
      await applyViewerOverlay(s.tabId, {
        visible: true,
        taskId: tabKey,
        controller: "agent",
        step: s.step || "",
      });
    }
    emitViewerState(tabKey);
  }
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

/** 페이지 이동 시 사용자 제어권 플래그와 뷰어 오버레이를 다시 주입한다. */
export async function reapplyUserControlOnNavigation(tabId: number): Promise<void> {
  const sessions = await loadSessions();
  const entry = Object.entries(sessions).find(([, s]) => s.tabId === tabId);
  if (!entry) return;
  const [tabKey, s] = entry;
  if (s.controller === "user") await applyUserControlFlag(tabId, true);
  if (visibleKeys.has(tabKey)) {
    await applyViewerOverlay(tabId, {
      visible: true,
      taskId: tabKey,
      controller: s.controller === "user" ? "user" : "agent",
      step: s.step || "",
    });
  }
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

function recordProgress(event: AgentBrowserProgress): void {
  const step = event.phase === "start" ? event.label || OP_TEXT[event.op] || "" : "";
  void updateSession(event.tabKey, { step }).then((updated) => {
    if (updated && visibleKeys.has(event.tabKey)) {
      void applyViewerOverlay(updated.tabId, {
        visible: true,
        taskId: event.tabKey,
        controller: updated.controller === "user" ? "user" : "agent",
        step,
      });
      emitViewerState(event.tabKey);
    }
  });
}

/** BROWSER_ACTION 지시를 Chrome 에이전트 창에서 실행한다. (포털·LMS·도서관 자동 로그인은 inu-action-core 공용 settleLogin 처리) */
export async function runAgentBrowserAction(
  instruction: unknown,
  deps: AgentBrowserDeps,
): Promise<AgentBrowserResult> {
  const body = (instruction as { request?: { body?: { tabKey?: string } } } | null)?.request?.body;
  const tabKey = body?.tabKey;
  try {
    return await runSharedAgentBrowserAction(instruction, chromeAgentBrowserDriver, {
      isUserInControl,
      onProgress: recordProgress,
      highlightDelayMs: () => (tabKey && visibleKeys.has(tabKey) ? VIEWER_HIGHLIGHT_DELAY_MS : 0),
      ...deps,
    });
  } finally {
    if (tabKey) {
      void updateSession(tabKey, { step: "" });
    }
  }
}
