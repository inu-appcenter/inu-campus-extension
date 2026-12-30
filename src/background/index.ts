import {
  classifyPortalError,
  createAgentActionExecutor,
  createLibraryAuthService,
  createLmsAuthService,
  getAccessTokenRemainingSeconds,
  PORTAL_LOGIN_URL,
  type AgentBridgeResponse,
  type RawClientActionInstruction,
} from "@inu-appcenter/inu-action-core";
import {
  cancelActivePortalScrapes,
  ChromePortalDriver,
} from "./chromePortalDriver";
import {
  ChromeAgentSessionStore,
  ChromeSessionCredentialStore,
  ChromeSessionSecretStore,
  ChromeSnapshotTimestampStore,
} from "./credentialStore";
import {
  agentSessionClient,
  EXTENSION_MAINTENANCE_ALARM,
  maskStudentId,
  registerNotificationClickHandler,
  runExtensionMaintenance,
  runExtensionSnapshotSync,
} from "./agentSync";
import { sanitizePortalActionData } from "./ssvSanitizer";
import {
  AGENT_BROWSER_CAPABILITIES,
  AGENT_BROWSER_CLEANUP_ALARM,
  AGENT_BROWSER_VIEWER_CAPABILITY,
  cleanupIdleAgentBrowsers,
  getAgentBrowserViewState,
  hideAgentBrowser,
  highlightAgentBrowserTarget,
  isBrowserActionInstruction,
  reapplyUserControlOnNavigation,
  runAgentBrowserAction,
  setAgentBrowserController,
  setAgentBrowserStateListener,
  showAgentBrowser,
} from "./agentBrowser";

const EXTENSION_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 INU-Campus-Extension";

const portalDriver = new ChromePortalDriver();
const cancelledActionIds = new Set<string>();

function markActionCancelled(actionId: string): void {
  if (!actionId) return;
  if (cancelledActionIds.size >= 50) {
    const first = cancelledActionIds.values().next().value;
    if (first) cancelledActionIds.delete(first);
  }
  cancelledActionIds.add(actionId);
}

function consumeActionCancelled(actionId: string): boolean {
  if (!actionId || !cancelledActionIds.has(actionId)) return false;
  cancelledActionIds.delete(actionId);
  return true;
}

const libraryAuthService = createLibraryAuthService({
  secretStore: ChromeSessionSecretStore,
  portalCredentialStore: ChromeSessionCredentialStore,
  userAgent: EXTENSION_USER_AGENT,
});

const lmsAuthService = createLmsAuthService({
  secretStore: ChromeSessionSecretStore,
  portalCredentialStore: ChromeSessionCredentialStore,
  userAgent: EXTENSION_USER_AGENT,
});

const executeAgentAction = createAgentActionExecutor({
  driver: portalDriver,
  credentialStore: ChromeSessionCredentialStore,
  allowServerConfirmed: true,
  domainAuthProviders: {
    LIBRARY: libraryAuthService,
    LMS: lmsAuthService,
  },
  allowSessionOnlyPortalAuth: false,
  userAgent: EXTENSION_USER_AGENT,
});

interface IncomingExtensionMessage {
  type: string;
  requestId?: string;
  payload?: any;
}

let pendingAuthRequesterTabId: number | null = null;
let pendingAuthWindowId: number | null = null;
let pendingAuthResolve: ((res: { success: boolean; studentId?: string; cancelled?: boolean }) => void) | null = null;

async function notifyRequesterTab(
  tabId: number | null,
  data: { success: boolean; studentId?: string; cancelled?: boolean },
): Promise<void> {
  if (tabId == null) return;
  try {
    await chrome.tabs.sendMessage(tabId, {
      type: "portalAuthCompleted",
      success: data.success,
      data,
    });
  } catch {
    // 탭이 이미 닫혔으면 무시
  }
}

async function broadcastSessionChanged(payload: {
  linked: boolean;
  studentId?: string;
  expiresAt?: number | null;
  reason?: string;
}): Promise<void> {
  try {
    const tabs = await chrome.tabs.query({});
    await Promise.all(
      tabs.map((tab) =>
        tab.id !== undefined
          ? chrome.tabs
              .sendMessage(tab.id, {
                type: "portalSessionChanged",
                data: payload,
              })
              .catch(() => {})
          : Promise.resolve(),
      ),
    );
  } catch {
    // 탭 조회 실패 시 무시
  }
}

async function broadcastRuntimeEvent(
  type: string,
  data: Record<string, unknown>,
  success = true,
): Promise<void> {
  try {
    const tabs = await chrome.tabs.query({});
    await Promise.all(
      tabs.map((tab) =>
        tab.id !== undefined
          ? chrome.tabs
              .sendMessage(tab.id, { type, success, data })
              .catch(() => {})
          : Promise.resolve(),
      ),
    );
  } catch {
    // 탭 조회 실패 시 무시
  }
}

async function clearAllAuthAndBroadcast(reason: string): Promise<void> {
  const session = await ChromeAgentSessionStore.getSession();
  const deviceId = await ChromeAgentSessionStore.getOrCreateDeviceId();
  await agentSessionClient.logoutAgentSession(session?.refreshToken, deviceId);
  await ChromeSessionCredentialStore.clearCredentials();
  await ChromeSnapshotTimestampStore.clearAll();
  await libraryAuthService.logout();
  await lmsAuthService.logout();
  await broadcastSessionChanged({
    linked: false,
    expiresAt: null,
    reason,
  });
  await broadcastRuntimeEvent("agentSessionCleared", { reason });
}

function buildAgentSessionPayload(
  session: { accessToken: string; userId: string },
  studentId?: string,
): Record<string, unknown> {
  const remaining = getAccessTokenRemainingSeconds(session.accessToken);
  return {
    accessToken: session.accessToken,
    userId: session.userId,
    expiresIn: remaining ?? 1800,
    portalLinked: Boolean(studentId),
    studentId: maskStudentId(studentId),
  };
}

function triggerMaintenance(): void {
  void runExtensionMaintenance({
    executeAction: executeAgentAction,
    onUnauthorized: () => clearAllAuthAndBroadcast("expired"),
  });
}

registerNotificationClickHandler();
setAgentBrowserStateListener((state) => {
  void broadcastRuntimeEvent("agentBrowserState", state as unknown as Record<string, unknown>);
});

// 학생이 에이전트 창을 넘겨받은 동안 및 뷰어 오버레이 표시 중: 새 페이지마다 상태 다시 심기
try {
  chrome.webNavigation?.onCommitted.addListener((details) => {
    if (details.frameId === 0) void reapplyUserControlOnNavigation(details.tabId);
  });
  chrome.webNavigation?.onCompleted.addListener((details) => {
    if (details.frameId === 0) void reapplyUserControlOnNavigation(details.tabId);
  });
} catch {
  // 무시
}

try {
  chrome.alarms?.create(AGENT_BROWSER_CLEANUP_ALARM, { periodInMinutes: 2 });
  chrome.alarms?.create(EXTENSION_MAINTENANCE_ALARM, { periodInMinutes: 15 });
  chrome.alarms?.onAlarm.addListener(async (alarm) => {
    if (alarm.name === AGENT_BROWSER_CLEANUP_ALARM) {
      await cleanupIdleAgentBrowsers();
      return;
    }
    if (alarm.name === EXTENSION_MAINTENANCE_ALARM) {
      triggerMaintenance();
    }
  });
  chrome.runtime?.onStartup?.addListener(() => {
    triggerMaintenance();
  });
  chrome.runtime?.onInstalled?.addListener(() => {
    triggerMaintenance();
  });
} catch {
  // 테스트 등 alarms 미지원 환경 무시
}

try {
  chrome.windows?.onRemoved.addListener((removedWindowId) => {
    if (pendingAuthWindowId !== null && removedWindowId === pendingAuthWindowId) {
      pendingAuthWindowId = null;
      if (pendingAuthResolve) {
        const resolveFn = pendingAuthResolve;
        pendingAuthResolve = null;
        resolveFn({ success: false, cancelled: true });
      }
    }
  });
} catch {
  // 무시
}

async function handleExtensionMessage(
  msg: IncomingExtensionMessage,
  sender?: chrome.runtime.MessageSender,
): Promise<AgentBridgeResponse> {
  const { type, payload, requestId } = msg;
  const wrap = (res: AgentBridgeResponse): AgentBridgeResponse => ({
    ...res,
    ...(requestId ? { requestId } : {}),
  });

  switch (type) {
    case "checkPortalAccount": {
      const creds = await ChromeSessionCredentialStore.getCredentials();
      const studentId = creds?.studentId || "";
      const expiresAt = creds?.studentId
        ? await ChromeSessionCredentialStore.getSessionExpiry()
        : null;

      return wrap({
        type: "checkPortalAccountResult",
        success: true,
        data: {
          linked: Boolean(creds?.studentId),
          studentId,
          expiresAt,
          authMode: creds?.studentId ? "session_credentials" : "none",
        },
      });
    }

    case "savePortalAccount": {
      try {
        const { studentId, password, persistSession = true } = payload || {};
        if (persistSession) {
          await ChromeSessionCredentialStore.saveCredentials({
            studentId,
            password,
          });
        } else {
          ChromeSessionCredentialStore.setEphemeralCredentials({
            studentId,
            password,
          });
        }
        return wrap({
          type: "savePortalAccountResult",
          success: true,
          data: { linked: true, persistSession: Boolean(persistSession) },
        });
      } catch (err: unknown) {
        return wrap({
          type: "savePortalAccountResult",
          success: false,
          errorMessage:
            err instanceof Error ? err.message : "포털 계정 저장 실패",
        });
      }
    }

    case "deletePortalAccount": {
      try {
        await clearAllAuthAndBroadcast("manual");
        return wrap({
          type: "deletePortalAccountResult",
          success: true,
          data: { linked: false },
        });
      } catch (err: unknown) {
        return wrap({
          type: "deletePortalAccountResult",
          success: false,
          errorMessage:
            err instanceof Error ? err.message : "포털 계정 삭제 실패",
        });
      }
    }

    case "syncCampusSnapshot": {
      const syncRes = await runExtensionSnapshotSync(
        {
          executeAction: executeAgentAction,
          onUnauthorized: () => clearAllAuthAndBroadcast("expired"),
        },
        { force: true },
      );
      return wrap({
        type: "syncCampusSnapshotResult",
        success: syncRes.synced,
        data: syncRes,
      });
    }

    case "getAgentSession": {
      const stored = await ChromeAgentSessionStore.getSession();
      if (!stored) {
        return wrap({
          type: "getAgentSessionResult",
          success: true,
          data: null,
        });
      }
      const fresh = await agentSessionClient.ensureFreshAgentSession(stored, { skewSeconds: 120 });
      if (fresh.status === "unauthorized") {
        await clearAllAuthAndBroadcast("expired");
        return wrap({
          type: "getAgentSessionResult",
          success: false,
          errorCode: "SESSION_EXPIRED",
          errorMessage: fresh.message,
        });
      }
      if (fresh.status !== "ok") {
        return wrap({
          type: "getAgentSessionResult",
          success: false,
          errorCode: "REFRESH_TRANSIENT_ERROR",
          errorMessage: fresh.message,
        });
      }
      const creds = await ChromeSessionCredentialStore.getCredentials();
      return wrap({
        type: "getAgentSessionResult",
        success: true,
        data: buildAgentSessionPayload(fresh.session, creds?.studentId),
      });
    }

    case "refreshAgentSession": {
      const stored = await ChromeAgentSessionStore.getSession();
      if (!stored) {
        return wrap({
          type: "refreshAgentSessionResult",
          success: false,
          errorCode: "NO_SESSION",
          errorMessage: "에이전트 로그인 세션이 없습니다.",
        });
      }
      const fresh = await agentSessionClient.ensureFreshAgentSession(stored, { force: true });
      if (fresh.status === "unauthorized") {
        await clearAllAuthAndBroadcast("expired");
        return wrap({
          type: "refreshAgentSessionResult",
          success: false,
          errorCode: "SESSION_EXPIRED",
          errorMessage: fresh.message,
        });
      }
      if (fresh.status !== "ok") {
        return wrap({
          type: "refreshAgentSessionResult",
          success: false,
          errorCode: "REFRESH_TRANSIENT_ERROR",
          errorMessage: fresh.message,
        });
      }
      const creds = await ChromeSessionCredentialStore.getCredentials();
      const payload = buildAgentSessionPayload(fresh.session, creds?.studentId);
      await broadcastRuntimeEvent("agentSessionUpdated", payload);
      return wrap({
        type: "refreshAgentSessionResult",
        success: true,
        data: payload,
      });
    }

    case "logoutAgentSession": {
      await clearAllAuthAndBroadcast("logout");
      return wrap({
        type: "logoutAgentSessionResult",
        success: true,
        data: { linked: false },
      });
    }

    case "checkLibraryAccount": {
      const creds = await libraryAuthService.getCredentials();
      const token = await libraryAuthService.getToken();
      const user = await libraryAuthService.getUserInfo();
      return wrap({
        type: "checkLibraryAccountResult",
        success: true,
        data: {
          linked: Boolean(creds || token),
          user,
        },
      });
    }

    case "saveLibraryAccount": {
      const loginId = String(payload?.loginId || payload?.studentId || "").trim();
      const password = String(payload?.password || "").trim();
      const res = await libraryAuthService.login({ loginId, password });
      return wrap({
        type: "saveLibraryAccountResult",
        success: res.success,
        data: res.success ? { linked: true, user: res.user } : undefined,
        errorMessage: res.errorMessage,
      });
    }

    case "deleteLibraryAccount": {
      await libraryAuthService.logout();
      return wrap({
        type: "deleteLibraryAccountResult",
        success: true,
        data: { linked: false },
      });
    }

    case "checkLmsAccount": {
      const creds = await lmsAuthService.getCredentials();
      const token = await lmsAuthService.getToken();
      const user = await lmsAuthService.getUserInfo();
      return wrap({
        type: "checkLmsAccountResult",
        success: true,
        data: {
          linked: Boolean(creds || token),
          user,
        },
      });
    }

    case "saveLmsAccount": {
      const username = String(payload?.username || payload?.studentId || "").trim();
      const password = String(payload?.password || "").trim();
      const res = await lmsAuthService.login({ username, password });
      return wrap({
        type: "saveLmsAccountResult",
        success: res.success,
        data: res.success ? { linked: true, user: res.user } : undefined,
        errorMessage: res.errorMessage,
      });
    }

    case "deleteLmsAccount": {
      await lmsAuthService.logout();
      return wrap({
        type: "deleteLmsAccountResult",
        success: true,
        data: { linked: false },
      });
    }

    case "openPortalAuthModal": {
      try {
        const existingCreds = await ChromeSessionCredentialStore.getCredentials();
        if (existingCreds?.studentId) {
          return wrap({
            type: "openPortalAuthModalResult",
            success: true,
            data: {
              success: true,
              studentId: existingCreds.studentId,
              alreadyLinked: true,
            },
          });
        }
        pendingAuthRequesterTabId = sender?.tab?.id ?? null;
        const authUrl = chrome.runtime.getURL("popup.html?mode=auth");
        const resultPromise = new Promise<{
          success: boolean;
          studentId?: string;
          cancelled?: boolean;
        }>((resolve) => {
          pendingAuthResolve = resolve;
          setTimeout(() => {
            if (pendingAuthResolve === resolve) {
              pendingAuthResolve = null;
              resolve({ success: false, cancelled: true });
            }
          }, 180_000);
        });

        const created = await chrome.windows.create({
          url: authUrl,
          type: "popup",
          width: 380,
          height: 580,
        });
        pendingAuthWindowId = created?.id ?? null;

        const authResult = await resultPromise;
        pendingAuthWindowId = null;
        return wrap({
          type: "openPortalAuthModalResult",
          success: authResult.success,
          data: authResult,
          errorCode: authResult.success ? undefined : "AUTH_CANCELLED",
          errorMessage: authResult.success
            ? undefined
            : "포털 로그인이 완료되지 않았습니다.",
        });
      } catch (err: unknown) {
        return wrap({
          type: "openPortalAuthModalResult",
          success: false,
          errorCode: "AUTH_MODAL_ERROR",
          errorMessage:
            err instanceof Error ? err.message : "로그인 창을 열 수 없습니다.",
        });
      }
    }

    case "completePortalAuth": {
      const studentId = String(payload?.studentId || "").trim();
      const password = String(payload?.password || "").trim();
      const persistSession = payload?.persistSession !== false;

      if (!studentId || !password) {
        return wrap({
          type: "completePortalAuthResult",
          success: false,
          errorCode: "INVALID_CREDENTIALS",
          errorMessage: "학번과 비밀번호를 모두 입력해 주세요.",
        });
      }

      const verifyRes = await portalDriver.verifyPortalLogin({
        studentId,
        password,
      });
      if (!verifyRes.ok) {
        return wrap({
          type: "completePortalAuthResult",
          success: false,
          errorCode: verifyRes.errorCode,
          errorMessage: verifyRes.errorMessage,
        });
      }

      const verifiedStudentId = verifyRes.studentId || studentId;

      if (persistSession) {
        await ChromeSessionCredentialStore.saveCredentials({
          studentId: verifiedStudentId,
          password,
        });
        try {
          const deviceId = await ChromeAgentSessionStore.getOrCreateDeviceId();
          const session = await agentSessionClient.loginWithPortal(
            verifiedStudentId,
            password,
            deviceId,
          );
          await broadcastRuntimeEvent(
            "agentSessionUpdated",
            buildAgentSessionPayload(session, verifiedStudentId),
          );
          triggerMaintenance();
        } catch (err) {
          console.warn("[ext] agent portal-login failed:", err);
        }
      } else {
        ChromeSessionCredentialStore.setEphemeralCredentials({
          studentId: verifiedStudentId,
          password,
        });
      }

      const expiresAt = persistSession
        ? await ChromeSessionCredentialStore.getSessionExpiry()
        : null;

      pendingAuthWindowId = null;
      const completionPayload = { success: true, studentId: verifiedStudentId };
      if (pendingAuthResolve) {
        const resolveFn = pendingAuthResolve;
        pendingAuthResolve = null;
        resolveFn(completionPayload);
      }
      await notifyRequesterTab(pendingAuthRequesterTabId, completionPayload);
      pendingAuthRequesterTabId = null;
      await broadcastSessionChanged({
        linked: true,
        studentId: verifiedStudentId,
        expiresAt,
        reason: "linked",
      });

      return wrap({
        type: "completePortalAuthResult",
        success: true,
        data: {
          linked: true,
          studentId: verifiedStudentId,
          persistSession,
          expiresAt,
        },
      });
    }

    case "fetchAcademicInfo": {
      try {
        const creds = await ChromeSessionCredentialStore.getCredentials();
        if (!creds) {
          return wrap({
            type: "fetchAcademicInfoResult",
            success: false,
            errorCode: "NO_CREDENTIALS",
            errorMessage: "포털 계정 연동이 필요합니다.",
          });
        }

        const rawSsv = await portalDriver.executeErpAction({
          creds,
          actionId: "PORTAL_GET_ACADEMIC_RECORD",
        });

        ChromeSessionCredentialStore.consumeEphemeralIfPresent();

        return wrap({
          type: "fetchAcademicInfoResult",
          success: true,
          data: { rawSsv },
        });
      } catch (err: unknown) {
        ChromeSessionCredentialStore.consumeEphemeralIfPresent();
        const errorMessage =
          err instanceof Error
            ? err.message
            : "학적 정보 조회 중 오류가 발생했습니다.";
        return wrap({
          type: "fetchAcademicInfoResult",
          success: false,
          errorCode: classifyPortalError(errorMessage),
          errorMessage,
        });
      }
    }

    case "cancelAgentAction": {
      const targetId = String(
        (payload as Record<string, unknown> | undefined)?.actionId ||
          requestId ||
          "",
      );
      markActionCancelled(targetId);
      const cancelledScrapes = cancelActivePortalScrapes();
      return wrap({
        type: "cancelAgentActionResult",
        success: true,
        data: { cancelled: true, cancelledScrapes },
      });
    }

    case "executeAgentAction": {
      try {
        const instruction = payload?.instruction as
          | RawClientActionInstruction
          | undefined;
        if (!instruction) {
          throw new Error("instruction 파라미터가 누락되었습니다.");
        }
        const cancelKey = String(
          instruction.action_id || instruction.actionId || requestId || "",
        );
        if (consumeActionCancelled(cancelKey)) {
          return wrap({
            type: "executeAgentActionResult",
            success: false,
            errorCode: "ACTION_CANCELLED",
            errorMessage: "사용자가 조회를 중단했어요.",
          });
        }
        // 에이전트 브라우저 조작 (열기/클릭/입력/선택/뒤로) — 작업별 숨은 창에서 실행
        if (isBrowserActionInstruction(instruction)) {
          const browserResult = await runAgentBrowserAction(instruction, {
            getCredentials: () => ChromeSessionCredentialStore.getCredentials(),
          });
          if (consumeActionCancelled(cancelKey)) {
            return wrap({
              type: "executeAgentActionResult",
              success: false,
              errorCode: "ACTION_CANCELLED",
              errorMessage: "사용자가 조회를 중단했어요.",
            });
          }
          if (browserResult.success) {
            await ChromeSessionCredentialStore.touchSession();
          }
          return wrap({
            type: "executeAgentActionResult",
            success: browserResult.success,
            data: browserResult.data,
            errorCode: browserResult.errorCode,
            errorMessage: browserResult.errorMessage,
          });
        }
        const actionResult = await executeAgentAction(instruction);
        const consumedEphemeral =
          ChromeSessionCredentialStore.consumeEphemeralIfPresent();

        if (consumeActionCancelled(cancelKey)) {
          return wrap({
            type: "executeAgentActionResult",
            success: false,
            errorCode: "ACTION_CANCELLED",
            errorMessage: "사용자가 조회를 중단했어요.",
          });
        }

        if (!actionResult.success) {
          const classified = actionResult.errorMessage
            ? classifyPortalError(actionResult.errorMessage)
            : actionResult.errorCode;
          if (classified === "INVALID_CREDENTIALS") {
            await ChromeSessionCredentialStore.clearCredentials();
            await broadcastSessionChanged({
              linked: false,
              expiresAt: null,
              reason: "auth_failed",
            });
          } else if (consumedEphemeral) {
            await broadcastSessionChanged({
              linked: false,
              expiresAt: null,
              reason: "ephemeral_consumed",
            });
          }
          return wrap({
            type: "executeAgentActionResult",
            success: false,
            data: actionResult.data,
            errorCode: actionResult.errorCode || classified,
            errorMessage: actionResult.errorMessage,
          });
        }

        const actionId =
          instruction.actionId || instruction.action_id || "";
        const sanitized = sanitizePortalActionData(actionId, actionResult.data);
        if (!sanitized.ok) {
          if (consumedEphemeral) {
            await broadcastSessionChanged({
              linked: false,
              expiresAt: null,
              reason: "ephemeral_consumed",
            });
          }
          return wrap({
            type: "executeAgentActionResult",
            success: false,
            errorCode: sanitized.errorCode,
            errorMessage: sanitized.errorMessage,
          });
        }

        if (consumedEphemeral) {
          await broadcastSessionChanged({
            linked: false,
            expiresAt: null,
            reason: "ephemeral_consumed",
          });
        } else {
          await ChromeSessionCredentialStore.touchSession();
        }

        return wrap({
          type: "executeAgentActionResult",
          success: true,
          data: sanitized.data !== undefined ? sanitized.data : actionResult,
        });
      } catch (err: unknown) {
        ChromeSessionCredentialStore.consumeEphemeralIfPresent();
        return wrap({
          type: "executeAgentActionResult",
          success: false,
          errorCode: "EXECUTION_ERROR",
          errorMessage:
            err instanceof Error ? err.message : "액션 실행 중 오류 발생",
        });
      }
    }

    case "agentBrowserViewer": {
      // 에이전트 작업 화면(에이전트 창) 보기·넘겨받기. 화면은 이 PC의 창으로만 보여 주고, 상태만 웹에 돌려준다.
      const cmd = (payload || {}) as { action?: string; taskId?: string; controller?: string; ref?: string; label?: string };
      const taskId = typeof cmd.taskId === "string" ? cmd.taskId : "";
      let ok = false;
      if (cmd.action === "show") ok = await showAgentBrowser(taskId);
      else if (cmd.action === "hide") ok = await hideAgentBrowser(taskId);
      else if (cmd.action === "control" && (cmd.controller === "user" || cmd.controller === "agent")) {
        ok = await setAgentBrowserController(taskId, cmd.controller);
      } else if (cmd.action === "highlight" && typeof cmd.ref === "string") {
        ok = await highlightAgentBrowserTarget(taskId, cmd.ref, typeof cmd.label === "string" ? cmd.label : undefined);
      }
      return wrap({
        type: "agentBrowserViewerResult",
        success: ok,
        data: { state: await getAgentBrowserViewState(taskId) },
        ...(ok ? {} : { errorCode: "NO_AGENT_PAGE", errorMessage: "이 작업의 화면이 열려 있지 않습니다." }),
      });
    }

    case "getExtensionStatus": {
      const creds = await ChromeSessionCredentialStore.getCredentials();
      const studentId = creds?.studentId || "";
      const expiresAt = creds?.studentId
        ? await ChromeSessionCredentialStore.getSessionExpiry()
        : null;
      const agentSession = await ChromeAgentSessionStore.getSession();
      const persistent = Boolean(creds?.studentId) && !ChromeSessionCredentialStore.isEphemeralActive();
      return wrap({
        type: "getExtensionStatusResult",
        success: true,
        data: {
          linked: Boolean(creds?.studentId),
          hasCredentials: Boolean(creds?.studentId),
          studentId,
          expiresAt,
          persistent,
          agentLoggedIn: Boolean(agentSession),
          version: chrome.runtime.getManifest?.().version,
          capabilities: [...AGENT_BROWSER_CAPABILITIES, AGENT_BROWSER_VIEWER_CAPABILITY],
        },
      });
    }

    case "openPortalLoginTab": {
      await chrome.tabs.create({ url: PORTAL_LOGIN_URL, active: true });
      return wrap({
        type: "openPortalLoginTabResult",
        success: true,
      });
    }

    default:
      return wrap({
        type: `${type}Result`,
        success: false,
        errorCode: "UNSUPPORTED_ACTION",
        errorMessage: `지원하지 않는 에이전트 액션입니다: ${type}`,
      });
  }
}

chrome.runtime.onMessage.addListener(
  (message: IncomingExtensionMessage, sender, sendResponse) => {
    if (!message || typeof message.type !== "string") {
      return false;
    }

    handleExtensionMessage(message, sender)
      .then((response) => sendResponse(response))
      .catch((err) => {
        sendResponse({
          type: `${message.type}Result`,
          requestId: message.requestId,
          success: false,
          errorCode: "UNHANDLED_ERROR",
          errorMessage:
            err instanceof Error ? err.message : "알 수 없는 오류가 발생했습니다.",
        });
      });

    return true;
  },
);
