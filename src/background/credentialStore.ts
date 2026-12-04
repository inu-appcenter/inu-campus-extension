import type {
  CredentialStore,
  KeyValueSecretStore,
  PortalCredentials,
} from "@inu-appcenter/inu-action-core";

const SESSION_KEY_PORTAL_CREDS = "unidorm_ext_portal_creds";
const SESSION_KEY_LAST_STUDENT_ID = "unidorm_ext_last_student_id";
const SESSION_KEY_EXPIRES_AT = "unidorm_ext_session_expires_at";

export const IDLE_TTL_MINUTES = 60;
export const IDLE_ALARM_NAME = "inu_session_idle_expire";

// 1회성(비저장) 자격증명은 Service Worker 메모리에서만 유지하고 사용 후 소비할 수 있습니다.
let ephemeralCredentials: PortalCredentials | null = null;

function scheduleIdleAlarm(): void {
  try {
    chrome.alarms?.create(IDLE_ALARM_NAME, {
      delayInMinutes: IDLE_TTL_MINUTES,
    });
  } catch {
    // 테스트 등 alarms 미지원 환경 무시
  }
}

function clearIdleAlarm(): void {
  try {
    chrome.alarms?.clear(IDLE_ALARM_NAME);
  } catch {
    // 무시
  }
}

/**
 * Chrome Extension MV3용 자격증명 저장소.
 * 디스크 평문 저장을 피하기 위해 브라우저 메모리 전용인 chrome.storage.session만 사용하며,
 * 60분 유휴 시 자동 만료됩니다.
 */
export const ChromeSessionCredentialStore: CredentialStore & {
  getLastKnownStudentId(): Promise<string>;
  setLastKnownStudentId(studentId: string): Promise<void>;
  setEphemeralCredentials(creds: PortalCredentials): void;
  consumeEphemeralIfPresent(): boolean;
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

  async getSessionExpiry(): Promise<number | null> {
    if (ephemeralCredentials) return null;
    const result = await chrome.storage.session.get(SESSION_KEY_EXPIRES_AT);
    const expiresAt = result[SESSION_KEY_EXPIRES_AT];
    return typeof expiresAt === "number" ? expiresAt : null;
  },

  async touchSession(): Promise<number | null> {
    if (ephemeralCredentials) return null;
    const result = await chrome.storage.session.get(SESSION_KEY_PORTAL_CREDS);
    const creds = result[SESSION_KEY_PORTAL_CREDS] as
      | Partial<PortalCredentials>
      | undefined;
    if (!creds?.studentId || !creds?.password) {
      return null;
    }
    const nextExpiresAt = Date.now() + IDLE_TTL_MINUTES * 60_000;
    await chrome.storage.session.set({
      [SESSION_KEY_EXPIRES_AT]: nextExpiresAt,
    });
    scheduleIdleAlarm();
    return nextExpiresAt;
  },

  async getCredentials(): Promise<PortalCredentials | null> {
    if (ephemeralCredentials) {
      return ephemeralCredentials;
    }
    const result = await chrome.storage.session.get([
      SESSION_KEY_PORTAL_CREDS,
      SESSION_KEY_EXPIRES_AT,
    ]);
    const expiresAt = result[SESSION_KEY_EXPIRES_AT];
    if (typeof expiresAt === "number" && Date.now() > expiresAt) {
      await this.clearCredentials();
      return null;
    }
    const creds = result[SESSION_KEY_PORTAL_CREDS] as
      | Partial<PortalCredentials>
      | undefined;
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
    const expiresAt = Date.now() + IDLE_TTL_MINUTES * 60_000;
    await chrome.storage.session.set({
      [SESSION_KEY_PORTAL_CREDS]: { studentId, password },
      [SESSION_KEY_LAST_STUDENT_ID]: studentId,
      [SESSION_KEY_EXPIRES_AT]: expiresAt,
    });
    scheduleIdleAlarm();
  },

  async clearCredentials(): Promise<void> {
    ephemeralCredentials = null;
    clearIdleAlarm();
    await chrome.storage.session.remove([
      SESSION_KEY_PORTAL_CREDS,
      SESSION_KEY_LAST_STUDENT_ID,
      SESSION_KEY_EXPIRES_AT,
    ]);
  },

  async getLastKnownStudentId(): Promise<string> {
    const creds = await this.getCredentials();
    if (creds?.studentId) return creds.studentId;
    const result = await chrome.storage.session.get(SESSION_KEY_LAST_STUDENT_ID);
    const sid = result[SESSION_KEY_LAST_STUDENT_ID];
    return typeof sid === "string" ? sid : "";
  },

  async setLastKnownStudentId(studentId: string): Promise<void> {
    if (!studentId.trim()) return;
    await chrome.storage.session.set({
      [SESSION_KEY_LAST_STUDENT_ID]: studentId.trim(),
    });
  },
};

/**
 * 도서관·LMS 토큰/유저정보를 위한 chrome.storage.session 기반 키-값 저장소.
 */
export const ChromeSessionSecretStore: KeyValueSecretStore = {
  async getItem(key: string): Promise<string | null> {
    const res = await chrome.storage.session.get(key);
    const val = res[key];
    return typeof val === "string" ? val : null;
  },
  async setItem(key: string, value: string): Promise<void> {
    await chrome.storage.session.set({ [key]: value });
  },
  async removeItem(key: string): Promise<void> {
    await chrome.storage.session.remove(key);
  },
};
