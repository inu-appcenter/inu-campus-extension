import type {
  AgentSessionStoreAdapter,
  CredentialStore,
  KeyValueSecretStore,
  PendingRefreshRequestStoreAdapter,
  PortalCredentials,
  StoredAgentSession,
} from "@inu-appcenter/inu-action-core";

const KEY_PORTAL_CREDS = "unidorm_ext_portal_creds";
const KEY_LAST_STUDENT_ID = "unidorm_ext_last_student_id";
const KEY_AGENT_SESSION = "inu_ext_agent_session";
const KEY_DEVICE_ID = "inu_ext_device_id";
const KEY_PENDING_REFRESH_ID = "inu_ext_pending_refresh_id";
const KEY_PENDING_REFRESH_TOKEN = "inu_ext_pending_refresh_token";
const KEY_SNAPSHOT_TIMESTAMPS = "inu_ext_snapshot_timestamps";

export const IDLE_ALARM_NAME = "inu_session_idle_expire";

// 1회성(비저장) 자격증명은 Service Worker 메모리에서만 유지하고 사용 후 소비한다.
let ephemeralCredentials: PortalCredentials | null = null;

function generateId(prefix: string): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;
    }
  } catch {
    // 폴백 사용
  }
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Chrome Extension MV3용 자격증명 저장소.
 * 앱과 동일하게 브라우저 재시작 후에도 유지되도록 `chrome.storage.local`을 사용한다.
 * 공용 PC 등에서 "유지" 체크를 해제한 경우 1회성 메모리 보관으로 동작한다.
 */
export const ChromeSessionCredentialStore: CredentialStore & {
  getLastKnownStudentId(): Promise<string>;
  setLastKnownStudentId(studentId: string): Promise<void>;
  setEphemeralCredentials(creds: PortalCredentials): void;
  consumeEphemeralIfPresent(): boolean;
  isEphemeralActive(): boolean;
  getSessionExpiry(): Promise<number | null>;
  touchSession(): Promise<number | null>;
} = {
  setEphemeralCredentials(creds: PortalCredentials): void {
    const studentId = creds.studentId?.trim();
    const password = creds.password?.trim();
    if (!studentId || !password) {
      throw new Error("학번과 비밀번호를 모두 입력해 주세요.");
    }
    ephemeralCredentials = { studentId, password };
  },

  consumeEphemeralIfPresent(): boolean {
    if (!ephemeralCredentials) return false;
    ephemeralCredentials = null;
    return true;
  },

  isEphemeralActive(): boolean {
    return ephemeralCredentials !== null;
  },

  async getSessionExpiry(): Promise<number | null> {
    // 영구 유지 모드에서는 만료 시각을 두지 않고, 1회성 모드도 null로 표시한다.
    return null;
  },

  async touchSession(): Promise<number | null> {
    return null;
  },

  async getCredentials(): Promise<PortalCredentials | null> {
    if (ephemeralCredentials) {
      return ephemeralCredentials;
    }
    const result = await chrome.storage.local.get([KEY_PORTAL_CREDS]);
    const creds = result[KEY_PORTAL_CREDS] as Partial<PortalCredentials> | undefined;
    if (!creds?.studentId || !creds?.password) {
      return null;
    }
    return {
      studentId: creds.studentId,
      password: creds.password,
    };
  },

  async saveCredentials(creds: PortalCredentials): Promise<void> {
    const studentId = creds.studentId?.trim();
    const password = creds.password?.trim();
    if (!studentId || !password) {
      throw new Error("학번과 비밀번호를 모두 입력해 주세요.");
    }
    ephemeralCredentials = null;
    await chrome.storage.local.set({
      [KEY_PORTAL_CREDS]: { studentId, password },
      [KEY_LAST_STUDENT_ID]: studentId,
    });
  },

  async clearCredentials(): Promise<void> {
    ephemeralCredentials = null;
    await chrome.storage.local.remove([KEY_PORTAL_CREDS, KEY_LAST_STUDENT_ID]);
  },

  async getLastKnownStudentId(): Promise<string> {
    const creds = await this.getCredentials();
    if (creds?.studentId) return creds.studentId;
    const result = await chrome.storage.local.get(KEY_LAST_STUDENT_ID);
    const sid = result[KEY_LAST_STUDENT_ID];
    return typeof sid === "string" ? sid : "";
  },

  async setLastKnownStudentId(studentId: string): Promise<void> {
    if (!studentId.trim()) return;
    await chrome.storage.local.set({
      [KEY_LAST_STUDENT_ID]: studentId.trim(),
    });
  },
};

/**
 * 도서관·LMS 토큰/유저정보를 위한 `chrome.storage.local` 기반 키-값 저장소.
 * 브라우저 재시작 후에도 자동 재연동/감시가 유지되도록 로컬 저장소를 사용하고,
 * 연동 해제/로그아웃 시 명시적으로 삭제한다.
 */
export const ChromeSessionSecretStore: KeyValueSecretStore = {
  async getItem(key: string): Promise<string | null> {
    const res = await chrome.storage.local.get(key);
    const val = res[key];
    return typeof val === "string" ? val : null;
  },
  async setItem(key: string, value: string): Promise<void> {
    await chrome.storage.local.set({ [key]: value });
  },
  async removeItem(key: string): Promise<void> {
    await chrome.storage.local.remove(key);
  },
};

export const ChromeAgentSessionStore: AgentSessionStoreAdapter = {
  async getSession(): Promise<StoredAgentSession | null> {
    const res = await chrome.storage.local.get(KEY_AGENT_SESSION);
    const raw = res[KEY_AGENT_SESSION] as Partial<StoredAgentSession> | undefined;
    if (!raw?.accessToken || !raw?.refreshToken || !raw?.userId) {
      return null;
    }
    return {
      accessToken: String(raw.accessToken),
      refreshToken: String(raw.refreshToken),
      userId: String(raw.userId),
    };
  },

  async saveSession(session: StoredAgentSession): Promise<void> {
    await chrome.storage.local.set({
      [KEY_AGENT_SESSION]: {
        accessToken: session.accessToken,
        refreshToken: session.refreshToken,
        userId: session.userId,
      },
    });
  },

  async clearSession(): Promise<void> {
    await chrome.storage.local.remove(KEY_AGENT_SESSION);
  },

  async getOrCreateDeviceId(): Promise<string> {
    const res = await chrome.storage.local.get(KEY_DEVICE_ID);
    const existing = res[KEY_DEVICE_ID];
    if (typeof existing === "string" && existing.trim().length >= 4) {
      return existing.trim();
    }
    const created = generateId("ext");
    await chrome.storage.local.set({ [KEY_DEVICE_ID]: created });
    return created;
  },
};

export const ChromePendingRefreshStore: PendingRefreshRequestStoreAdapter = {
  async getOrCreate(refreshToken: string): Promise<string> {
    const res = await chrome.storage.local.get([KEY_PENDING_REFRESH_TOKEN, KEY_PENDING_REFRESH_ID]);
    if (
      res[KEY_PENDING_REFRESH_TOKEN] === refreshToken &&
      typeof res[KEY_PENDING_REFRESH_ID] === "string" &&
      res[KEY_PENDING_REFRESH_ID].length >= 8
    ) {
      return res[KEY_PENDING_REFRESH_ID] as string;
    }
    const requestId = generateId("req");
    await chrome.storage.local.set({
      [KEY_PENDING_REFRESH_TOKEN]: refreshToken,
      [KEY_PENDING_REFRESH_ID]: requestId,
    });
    return requestId;
  },

  async clear(): Promise<void> {
    await chrome.storage.local.remove([KEY_PENDING_REFRESH_TOKEN, KEY_PENDING_REFRESH_ID]);
  },
};

export const ChromeSnapshotTimestampStore = {
  async getTimestamp(key: string): Promise<number> {
    const res = await chrome.storage.local.get(KEY_SNAPSHOT_TIMESTAMPS);
    const map = (res[KEY_SNAPSHOT_TIMESTAMPS] as Record<string, unknown> | undefined) ?? {};
    const val = Number(map[key]);
    return Number.isFinite(val) && val > 0 ? val : 0;
  },

  async setTimestamp(key: string, ts: number): Promise<void> {
    const res = await chrome.storage.local.get(KEY_SNAPSHOT_TIMESTAMPS);
    const map = { ...((res[KEY_SNAPSHOT_TIMESTAMPS] as Record<string, number> | undefined) ?? {}) };
    map[key] = ts;
    await chrome.storage.local.set({ [KEY_SNAPSHOT_TIMESTAMPS]: map });
  },

  async clearAll(): Promise<void> {
    await chrome.storage.local.remove(KEY_SNAPSHOT_TIMESTAMPS);
  },
};
