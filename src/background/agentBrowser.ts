/**
 * 에이전트 브라우저 (BROWSER_ACTION 프로토콜)
 *
 * 서버의 에이전트가 "이 페이지를 열어라 / e12를 눌러라 / e3에 '장학'을 입력해라"를 보내면,
 * 작업(tabKey)마다 하나씩 띄운 최소화된 창에서 사용자 브라우저 세션으로 실행하고 결과 페이지 스냅샷을 돌려준다.
 *
 * - 학교 도메인(*.inu.ac.kr)만 연다. 다른 도메인으로 이동하면 중단한다.
 * - 포털 로그인 화면을 만나면 연동된 포털 계정으로 자동 로그인한다(비밀번호는 서버로 보내지 않는다).
 * - 페이지 알림창(alert/confirm)은 dialogHook이 가로채 기록하고, 결과 스냅샷의 dialogs로 돌려준다.
 * - 쓰지 않는 창은 일정 시간 뒤 닫는다.
 */
import {
  isAllowedInuBrowseUrl,
  isPortalLoginUrl,
  isPortalReadyUrl,
  PORTAL_LOGIN_URL,
  submitPortalLoginInPage,
  type PortalCredentials,
} from "@inu-appcenter/inu-action-core";
import {
  markAgentWindowInPage,
  performAgentOpInPage,
  snapshotAgentPageInPage,
  type AgentOpResult,
  type AgentPageSnapshot,
} from "./agentPageScripts";

export const AGENT_BROWSER_CLEANUP_ALARM = "inuAgentBrowserCleanup";
const SESSIONS_STORAGE_KEY = "inuAgentBrowserSessions";
const IDLE_CLOSE_MS = 8 * 60 * 1000;
const NAV_TIMEOUT_MS = 20_000;
const NAV_START_GRACE_MS = 1_000;
const RENDER_SETTLE_MS = 800;
const BOOTSTRAP_URL = "https://www.inu.ac.kr/robots.txt"; // 같은 사이트(inu.ac.kr)의 가벼운 문서: 창 표식을 먼저 심는다
const STARINU_SSO_CALLBACK_URL = "https://starinu.inu.ac.kr/common/user/ssoLogin.do?ssoGb=STARlnU";
const STARINU_SSO_LOGIN_URL = `${PORTAL_LOGIN_URL}?redirectUrl=${STARINU_SSO_CALLBACK_URL}`;

type BrowserOp = "open" | "click" | "type" | "select" | "back";

interface AgentBrowserSession {
  tabId: number;
  windowId: number | null;
  lastUsed: number;
}

export interface AgentBrowserDeps {
  getCredentials: () => Promise<PortalCredentials | null>;
}

export interface AgentBrowserResult {
  success: boolean;
  data?: (AgentPageSnapshot & { navigated?: boolean }) | Record<string, unknown>;
  errorCode?: string;
  errorMessage?: string;
}

interface BrowserActionBody {
  op?: string;
  tabKey?: string;
  currentUrl?: string | null;
  ref?: string;
  text?: string;
  value?: string;
  submit?: boolean;
  approved?: boolean;
}

export function isBrowserActionInstruction(instruction: unknown): boolean {
  const ins = instruction as { protocol?: string } | null;
  return Boolean(ins && ins.protocol === "BROWSER_ACTION");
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
 * expectNav=false면 잠깐(NAV_START_GRACE_MS) 지켜보다가 이동이 없으면 화면 갱신만 기다린다.
 */
async function runAndWait(
  tabId: number,
  trigger: () => Promise<unknown>,
  expectNav: boolean,
): Promise<{ navigated: boolean; triggerResult: unknown }> {
  let started = false;
  let completed = false;
  let historyChanged = false;
  let resolveCompleted: () => void = () => {};
  const completedPromise = new Promise<void>((resolve) => {
    resolveCompleted = resolve;
  });

  const onBefore = (d: chrome.webNavigation.WebNavigationParentedCallbackDetails) => {
    if (d.tabId === tabId && d.frameId === 0) started = true;
  };
  const onDone = (d: chrome.webNavigation.WebNavigationFramedCallbackDetails) => {
    if (d.tabId === tabId && d.frameId === 0) {
      completed = true;
      resolveCompleted();
    }
  };
  const onHistory = (d: chrome.webNavigation.WebNavigationTransitionCallbackDetails) => {
    if (d.tabId === tabId && d.frameId === 0) historyChanged = true;
  };
  chrome.webNavigation.onBeforeNavigate.addListener(onBefore);
  chrome.webNavigation.onCompleted.addListener(onDone);
  chrome.webNavigation.onErrorOccurred.addListener(onDone);
  chrome.webNavigation.onHistoryStateUpdated.addListener(onHistory);

  try {
    const triggerResult = await trigger();
    if (!expectNav) {
      const until = Date.now() + NAV_START_GRACE_MS;
      while (!started && Date.now() < until) await delay(100);
    }
    if (expectNav || started) {
      await Promise.race([completedPromise, delay(NAV_TIMEOUT_MS)]);
    }
    await delay(RENDER_SETTLE_MS);
    return { navigated: started || completed || historyChanged, triggerResult };
  } finally {
    chrome.webNavigation.onBeforeNavigate.removeListener(onBefore);
    chrome.webNavigation.onCompleted.removeListener(onDone);
    chrome.webNavigation.onErrorOccurred.removeListener(onDone);
    chrome.webNavigation.onHistoryStateUpdated.removeListener(onHistory);
  }
}

async function navigate(tabId: number, url: string): Promise<void> {
  await runAndWait(tabId, () => chrome.tabs.update(tabId, { url }), true);
}

async function currentUrl(tabId: number): Promise<string> {
  try {
    return (await chrome.tabs.get(tabId)).url || "";
  } catch {
    return "";
  }
}

async function takeSnapshot(tabId: number): Promise<AgentPageSnapshot> {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func: snapshotAgentPageInPage,
    args: [30000, 400],
  });
  const snap = results?.[0]?.result as AgentPageSnapshot | undefined;
  if (!snap) throw new Error("페이지 내용을 읽지 못했습니다.");
  return snap;
}

async function markWindow(tabId: number): Promise<void> {
  try {
    await chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func: markAgentWindowInPage });
  } catch {
    // 표식을 못 심어도 조작은 가능 (알림창 가로채기만 빠짐)
  }
}

// --------------------------------------------------------------------------- 창 준비
async function getSessionTab(tabKey: string): Promise<AgentBrowserSession | null> {
  const sessions = await loadSessions();
  const s = sessions[tabKey];
  if (s && (await tabExists(s.tabId))) return s;
  return null;
}

async function createSessionTab(tabKey: string): Promise<AgentBrowserSession> {
  await cleanupIdleAgentBrowsers();
  let session: AgentBrowserSession;
  try {
    const win = await chrome.windows.create({ url: BOOTSTRAP_URL, focused: false, state: "minimized", type: "normal" });
    const tabId = win?.tabs?.[0]?.id;
    if (tabId === undefined) throw new Error("no tab");
    session = { tabId, windowId: win.id ?? null, lastUsed: Date.now() };
  } catch {
    // 창을 만들 수 없는 환경이면 현재 창의 비활성 탭으로 대신한다
    const tab = await chrome.tabs.create({ url: BOOTSTRAP_URL, active: false });
    if (tab.id === undefined) throw new Error("에이전트 브라우저 탭을 만들지 못했습니다.");
    session = { tabId: tab.id, windowId: null, lastUsed: Date.now() };
  }
  await runAndWait(session.tabId, async () => undefined, true).catch(() => undefined);
  await markWindow(session.tabId);
  const sessions = await loadSessions();
  sessions[tabKey] = session;
  await saveSessions(sessions);
  return session;
}

async function touchSession(tabKey: string, session: AgentBrowserSession): Promise<void> {
  const sessions = await loadSessions();
  sessions[tabKey] = { ...session, lastUsed: Date.now() };
  await saveSessions(sessions);
}

// --------------------------------------------------------------------------- 로그인 처리
interface SettleOutcome {
  snapshot?: AgentPageSnapshot;
  errorCode?: string;
  errorMessage?: string;
}

function sameDocument(a: string, b: string): boolean {
  try {
    const ua = new URL(a);
    const ub = new URL(b);
    return ua.hostname === ub.hostname && ua.pathname === ub.pathname;
  } catch {
    return a === b;
  }
}

/**
 * 현재 페이지가 로그인 화면이면 연동 계정으로 로그인하고 원래 가려던 곳(wantUrl)으로 돌아온 뒤 스냅샷을 찍는다.
 */
async function settleLogin(
  tabId: number,
  wantUrl: string,
  deps: AgentBrowserDeps,
): Promise<SettleOutcome> {
  let loginSubmitted = false;
  let ssoTried = false;
  let returned = false;

  for (let i = 0; i < 7; i += 1) {
    const url = await currentUrl(tabId);
    if (url && !url.startsWith("about:") && !isAllowedInuBrowseUrl(url)) {
      return { errorCode: "EXTERNAL_NAVIGATION", errorMessage: "학교 밖 사이트로 이동해서 중단했습니다." };
    }

    if (isPortalLoginUrl(url)) {
      const creds = await deps.getCredentials();
      if (!creds) return { errorCode: "AUTH_REQUIRED", errorMessage: "인천대학교 포털 계정 연동이 필요합니다." };
      if (loginSubmitted) return { errorCode: "LOGIN_FAILED", errorMessage: "포털 자동 로그인에 실패했습니다. 계정 연동 상태를 확인해 주세요." };
      loginSubmitted = true;
      await runAndWait(
        tabId,
        () =>
          chrome.scripting.executeScript({
            target: { tabId },
            world: "MAIN",
            func: submitPortalLoginInPage,
            args: [creds.studentId, creds.password],
          }),
        true,
      );
      continue;
    }

    // 로그인 뒤 포털 메인에 머물렀으면 원래 가려던 곳으로 돌아간다
    if (loginSubmitted && !returned && !sameDocument(url, wantUrl) && isPortalReadyUrl(url) && !wantUrl.includes("portal.inu.ac.kr")) {
      returned = true;
      const isStarinu = wantUrl.includes("starinu.inu.ac.kr");
      await navigate(tabId, isStarinu && ssoTried ? STARINU_SSO_CALLBACK_URL : wantUrl);
      continue;
    }

    const snap = await takeSnapshot(tabId);
    if (snap.loginWall) {
      const creds = await deps.getCredentials();
      if (!creds) return { errorCode: "AUTH_REQUIRED", errorMessage: "인천대학교 포털 계정 연동이 필요합니다." };
      if (ssoTried) return { snapshot: snap };
      ssoTried = true;
      const isStarinu = snap.url.includes("starinu.inu.ac.kr");
      const ssoUrl = isStarinu ? STARINU_SSO_LOGIN_URL : snap.loginLink || null;
      if (!ssoUrl) return { snapshot: snap };
      await navigate(tabId, ssoUrl);
      continue;
    }

    // STARinU는 SSO 콜백 뒤 메인으로 오므로, 다른 화면을 원했으면 한 번 더 이동
    if ((loginSubmitted || ssoTried) && !returned && !sameDocument(snap.url, wantUrl) && isAllowedInuBrowseUrl(wantUrl)) {
      returned = true;
      await navigate(tabId, wantUrl);
      continue;
    }
    return { snapshot: snap };
  }
  return { errorCode: "LOGIN_LOOP", errorMessage: "로그인 과정이 반복되어 중단했습니다." };
}

// --------------------------------------------------------------------------- 실행
export async function runAgentBrowserAction(
  instruction: unknown,
  deps: AgentBrowserDeps,
): Promise<AgentBrowserResult> {
  const ins = instruction as { request?: { url?: string; body?: unknown } } | null;
  const body = (ins?.request?.body || {}) as BrowserActionBody;
  const op = String(body.op || "") as BrowserOp;
  const tabKey = String(body.tabKey || "");
  const targetUrl = String(ins?.request?.url || body.currentUrl || "");

  if (!/^[\w-]{1,100}$/.test(tabKey)) {
    return { success: false, errorCode: "INVALID_REQUEST", errorMessage: "작업 식별자가 올바르지 않습니다." };
  }
  if (!["open", "click", "type", "select", "back"].includes(op)) {
    return { success: false, errorCode: "UNSUPPORTED_OP", errorMessage: `지원하지 않는 브라우저 동작입니다: ${op}` };
  }

  let session = await getSessionTab(tabKey);

  if (op === "open") {
    if (!isAllowedInuBrowseUrl(targetUrl)) {
      return { success: false, errorCode: "UNAUTHORIZED_TARGET", errorMessage: "인천대학교 공식 도메인(*.inu.ac.kr)만 열 수 있습니다." };
    }
    session = session || (await createSessionTab(tabKey));
    await navigate(session.tabId, targetUrl);
    const settled = await settleLogin(session.tabId, targetUrl, deps);
    await touchSession(tabKey, session);
    if (!settled.snapshot) return { success: false, errorCode: settled.errorCode, errorMessage: settled.errorMessage };
    return { success: true, data: { ...settled.snapshot, navigated: true } };
  }

  // 나머지 동작은 열려 있는 페이지가 필요하다. 창이 닫혔으면 마지막 페이지를 다시 열고 새 번호를 돌려준다.
  if (!session) {
    const reopenUrl = String(body.currentUrl || "");
    if (!isAllowedInuBrowseUrl(reopenUrl)) {
      return { success: false, errorCode: "NO_PAGE", errorMessage: "열려 있는 페이지가 없습니다. 먼저 페이지를 여세요." };
    }
    session = await createSessionTab(tabKey);
    await navigate(session.tabId, reopenUrl);
    const settled = await settleLogin(session.tabId, reopenUrl, deps);
    await touchSession(tabKey, session);
    return {
      success: false,
      errorCode: "STALE_REF",
      errorMessage: "브라우저 창이 닫혀 페이지를 다시 열었습니다. 새 요소 번호로 다시 시도하세요.",
      data: settled.snapshot,
    };
  }

  const tabId = session.tabId;
  const before = await currentUrl(tabId);

  if (op === "back") {
    await runAndWait(tabId, () => chrome.tabs.goBack(tabId), true);
  } else {
    const { triggerResult } = await runAndWait(
      tabId,
      async () => {
        const results = await chrome.scripting.executeScript({
          target: { tabId },
          world: "MAIN",
          func: performAgentOpInPage,
          args: [op, String(body.ref || ""), body.text ?? null, body.value ?? null, Boolean(body.submit), body.approved === true],
        });
        return results?.[0]?.result as AgentOpResult | undefined;
      },
      false,
    );
    const opResult = triggerResult as AgentOpResult | undefined;
    if (!opResult?.ok) {
      const snap = await takeSnapshot(tabId).catch(() => undefined);
      await touchSession(tabKey, session);
      return {
        success: false,
        errorCode: opResult?.errorCode || "OP_FAILED",
        errorMessage: opResult?.error || "페이지 조작에 실패했습니다.",
        data: snap,
      };
    }
  }

  const settled = await settleLogin(tabId, before || targetUrl, deps);
  await touchSession(tabKey, session);
  if (!settled.snapshot) {
    if (settled.errorCode === "EXTERNAL_NAVIGATION") {
      await runAndWait(tabId, () => chrome.tabs.goBack(tabId), true).catch(() => undefined);
    }
    return { success: false, errorCode: settled.errorCode, errorMessage: settled.errorMessage };
  }
  return { success: true, data: { ...settled.snapshot, navigated: !sameDocument(settled.snapshot.url, before) } };
}

/** 확장 프로그램이 지원하는 에이전트 기능 (웹이 getExtensionStatus로 확인) */
export const AGENT_BROWSER_CAPABILITIES = ["browser_action"] as const;
