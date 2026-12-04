import {
  classifyPortalError,
  createAgentActionExecutor,
  createLibraryAuthService,
  createLmsAuthService,
  PORTAL_LOGIN_URL,
  type AgentBridgeResponse,
  type RawClientActionInstruction,
} from "@inu-appcenter/inu-action-core";
import {
  ChromePortalDriver,
  hasActivePortalBrowserSession,
} from "./chromePortalDriver";
import {
  ChromeSessionCredentialStore,
  ChromeSessionSecretStore,
} from "./credentialStore";

const EXTENSION_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 INU-Campus-Extension";

const portalDriver = new ChromePortalDriver();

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
  domainAuthProviders: {
    LIBRARY: libraryAuthService,
    LMS: lmsAuthService,
  },
  allowSessionOnlyPortalAuth: true,
  userAgent: EXTENSION_USER_AGENT,
});

interface IncomingExtensionMessage {
  type: string;
  requestId?: string;
  payload?: any;
}

let pendingAuthRequesterTabId: number | null = null;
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
      const hasBrowserSession = await hasActivePortalBrowserSession();
      const studentId =
        creds?.studentId ||
        (await ChromeSessionCredentialStore.getLastKnownStudentId());

      return wrap({
        type: "checkPortalAccountResult",
        success: true,
        data: {
          linked: Boolean(creds?.studentId || hasBrowserSession),
          studentId,
          authMode: creds?.studentId
            ? "session_credentials"
            : hasBrowserSession
              ? "browser_cookie"
              : "none",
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
        await ChromeSessionCredentialStore.clearCredentials();
        await libraryAuthService.logout();
        await lmsAuthService.logout();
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

        await chrome.windows.create({
          url: authUrl,
          type: "popup",
          width: 380,
          height: 540,
        });

        const authResult = await resultPromise;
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
          errorMessage: "학번과 비밀번호를 모두 입력해 주세요.",
        });
      }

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

      const completionPayload = { success: true, studentId };
      if (pendingAuthResolve) {
        const resolveFn = pendingAuthResolve;
        pendingAuthResolve = null;
        resolveFn(completionPayload);
      }
      await notifyRequesterTab(pendingAuthRequesterTabId, completionPayload);
      pendingAuthRequesterTabId = null;

      return wrap({
        type: "completePortalAuthResult",
        success: true,
        data: { linked: true, studentId, persistSession },
      });
    }

    case "fetchAcademicInfo": {
      try {
        const creds = await ChromeSessionCredentialStore.getCredentials();
        const hasSession = await hasActivePortalBrowserSession();
        if (!creds && !hasSession) {
          return wrap({
            type: "fetchAcademicInfoResult",
            success: false,
            errorCode: "NO_CREDENTIALS",
            errorMessage: "포털 계정 연동 또는 포털 로그인이 필요합니다.",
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

    case "executeAgentAction": {
      try {
        const instruction = payload?.instruction as
          | RawClientActionInstruction
          | undefined;
        if (!instruction) {
          throw new Error("instruction 파라미터가 누락되었습니다.");
        }
        const actionResult = await executeAgentAction(instruction);
        ChromeSessionCredentialStore.consumeEphemeralIfPresent();
        return wrap({
          type: "executeAgentActionResult",
          success: actionResult.success,
          data:
            actionResult.data !== undefined ? actionResult.data : actionResult,
          errorCode: actionResult.errorCode,
          errorMessage: actionResult.errorMessage,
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

    case "getExtensionStatus": {
      const creds = await ChromeSessionCredentialStore.getCredentials();
      const hasBrowserSession = await hasActivePortalBrowserSession();
      const studentId =
        creds?.studentId ||
        (await ChromeSessionCredentialStore.getLastKnownStudentId());
      return wrap({
        type: "getExtensionStatusResult",
        success: true,
        data: {
          linked: Boolean(creds?.studentId || hasBrowserSession),
          hasCredentials: Boolean(creds?.studentId),
          hasBrowserSession,
          studentId,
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
