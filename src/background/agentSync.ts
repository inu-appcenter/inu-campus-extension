import {
  createAgentSessionClient,
  createCampusSnapshotCollector,
  maybeSyncCampusSnapshot,
  runDeviceWatches,
  type ClientActionResult,
  type RawClientActionInstruction,
} from "@inu-appcenter/inu-action-core";
import {
  ChromeAgentSessionStore,
  ChromePendingRefreshStore,
  ChromeSnapshotTimestampStore,
} from "./credentialStore";

export const AGENT_CORE_URL = "https://inu-agent-core.inuappcenter.kr";
export const AGENT_WEB_URL = "https://inu-agent.inuappcenter.kr/";
export const EXTENSION_MAINTENANCE_ALARM = "inu_extension_maintenance";

export const agentSessionClient = createAgentSessionClient({
  agentCoreUrl: AGENT_CORE_URL,
  sessionStore: ChromeAgentSessionStore,
  pendingRefreshStore: ChromePendingRefreshStore,
});

export function maskStudentId(studentId?: string | null): string {
  const clean = (studentId || "").trim();
  if (!clean) return "";
  return clean.length <= 4 ? clean : `${clean.slice(0, 4)}****`;
}

export async function notifyDesktop(title: string, body: string): Promise<boolean> {
  try {
    if (!chrome.notifications?.create) return false;
    const iconUrl = chrome.runtime.getURL("icons/icon128.png");
    await new Promise<void>((resolve) => {
      chrome.notifications.create(
        `inu_watch_${Date.now()}`,
        {
          type: "basic",
          iconUrl,
          title: title || "챗불이 에이전트",
          message: body || "감시 중인 항목에 변화가 있어요.",
        },
        () => resolve(),
      );
    });
    return true;
  } catch {
    return false;
  }
}

export function registerNotificationClickHandler(): void {
  try {
    chrome.notifications?.onClicked.addListener(() => {
      void (async () => {
        try {
          const tabs = await chrome.tabs.query({ url: `${AGENT_WEB_URL}*` });
          const existing = tabs.find((t) => typeof t.id === "number");
          if (existing?.id !== undefined) {
            await chrome.tabs.update(existing.id, { active: true });
            if (typeof existing.windowId === "number") {
              await chrome.windows?.update(existing.windowId, { focused: true }).catch(() => {});
            }
          } else {
            await chrome.tabs.create({ url: AGENT_WEB_URL, active: true });
          }
        } catch {
          // 무시
        }
      })();
    });
  } catch {
    // 테스트 등 미지원 환경 무시
  }
}

let maintenanceInFlight = false;

export interface MaintenanceHooks {
  executeAction: (raw: RawClientActionInstruction) => Promise<ClientActionResult>;
  onUnauthorized?: () => Promise<void>;
}

export async function runExtensionMaintenance(hooks: MaintenanceHooks): Promise<void> {
  if (maintenanceInFlight) return;
  maintenanceInFlight = true;
  try {
    const stored = await ChromeAgentSessionStore.getSession();
    if (!stored) return;

    const fresh = await agentSessionClient.ensureFreshAgentSession(stored, { skewSeconds: 120 });
    if (fresh.status === "unauthorized") {
      if (hooks.onUnauthorized) await hooks.onUnauthorized();
      return;
    }
    if (fresh.status !== "ok") return;

    const collector = createCampusSnapshotCollector(hooks.executeAction);
    await maybeSyncCampusSnapshot(fresh.session, {
      agentCoreUrl: AGENT_CORE_URL,
      getTimestamp: (k) => ChromeSnapshotTimestampStore.getTimestamp(k),
      setTimestamp: (k, ts) => ChromeSnapshotTimestampStore.setTimestamp(k, ts),
      loadLocalSnapshot: collector,
    });

    await runDeviceWatches(fresh.session, {
      agentCoreUrl: AGENT_CORE_URL,
      mode: "foreground",
      executeAction: hooks.executeAction,
      notifyLocal: notifyDesktop,
    });
  } finally {
    maintenanceInFlight = false;
  }
}

export async function runExtensionSnapshotSync(
  hooks: MaintenanceHooks,
  options: { force?: boolean } = {},
): Promise<{ synced: boolean; reason: string }> {
  if (maintenanceInFlight) {
    return { synced: false, reason: "in_flight" };
  }
  maintenanceInFlight = true;
  try {
    const stored = await ChromeAgentSessionStore.getSession();
    if (!stored) return { synced: false, reason: "unauthorized" };

    const fresh = await agentSessionClient.ensureFreshAgentSession(stored, { skewSeconds: 120 });
    if (fresh.status === "unauthorized") {
      if (hooks.onUnauthorized) await hooks.onUnauthorized();
      return { synced: false, reason: "unauthorized" };
    }
    if (fresh.status !== "ok") {
      return { synced: false, reason: "session_error" };
    }

    const collector = createCampusSnapshotCollector(hooks.executeAction);
    return await maybeSyncCampusSnapshot(fresh.session, {
      agentCoreUrl: AGENT_CORE_URL,
      getTimestamp: (k) => ChromeSnapshotTimestampStore.getTimestamp(k),
      setTimestamp: (k, ts) => ChromeSnapshotTimestampStore.setTimestamp(k, ts),
      loadLocalSnapshot: collector,
      force: options.force,
    });
  } finally {
    maintenanceInFlight = false;
  }
}
