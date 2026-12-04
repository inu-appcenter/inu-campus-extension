interface ExtensionStatusData {
  linked?: boolean;
  hasCredentials?: boolean;
  hasBrowserSession?: boolean;
  studentId?: string;
}

async function refreshStatus(): Promise<ExtensionStatusData> {
  const linkedEl = document.getElementById("status-linked");
  const sidEl = document.getElementById("status-student-id");
  const cookieEl = document.getElementById("status-cookie");
  const linkedActions = document.getElementById("linked-actions");
  const form = document.getElementById("portal-auth-form");

  try {
    const res = await chrome.runtime.sendMessage({ type: "getExtensionStatus" });
    const data: ExtensionStatusData = res?.data || {};
    const isLinked = Boolean(data.linked);

    if (linkedEl) {
      linkedEl.textContent = isLinked ? "연동됨" : "미연동";
    }
    if (sidEl) {
      sidEl.textContent = data.studentId || "-";
    }
    if (cookieEl) {
      cookieEl.textContent = data.hasBrowserSession ? "활성" : "없음";
    }

    if (isLinked) {
      linkedActions?.classList.remove("hidden");
      form?.classList.add("hidden");
    } else {
      linkedActions?.classList.add("hidden");
      form?.classList.remove("hidden");
    }

    return data;
  } catch {
    if (linkedEl) linkedEl.textContent = "상태 조회 실패";
    return {};
  }
}

document.addEventListener("DOMContentLoaded", async () => {
  const params = new URLSearchParams(window.location.search);
  const isAuthMode = params.get("mode") === "auth";

  const form = document.getElementById("portal-auth-form") as HTMLFormElement | null;
  const linkedActions = document.getElementById("linked-actions");
  const sidInput = document.getElementById("input-student-id") as HTMLInputElement | null;
  const pwInput = document.getElementById("input-password") as HTMLInputElement | null;
  const persistInput = document.getElementById("input-persist-session") as HTMLInputElement | null;
  const changeAccountBtn = document.getElementById("btn-change-account");
  const cancelChangeBtn = document.getElementById("btn-cancel-change");
  const clearBtn = document.getElementById("btn-clear-session");
  const feedbackEl = document.getElementById("feedback");

  const statusData = await refreshStatus();

  if (isAuthMode && statusData.linked) {
    // 이미 연동된 상태에서 mode=auth로 열린 경우 안내 후 폼은 숨김 유지
    if (feedbackEl) {
      feedbackEl.textContent = "이미 포털 세션이 연동되어 있습니다.";
    }
  } else if (isAuthMode) {
    sidInput?.focus();
  }

  changeAccountBtn?.addEventListener("click", () => {
    linkedActions?.classList.add("hidden");
    form?.classList.remove("hidden");
    cancelChangeBtn?.classList.remove("hidden");
    sidInput?.focus();
  });

  cancelChangeBtn?.addEventListener("click", () => {
    form?.classList.add("hidden");
    linkedActions?.classList.remove("hidden");
    cancelChangeBtn?.classList.add("hidden");
  });

  form?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const studentId = sidInput?.value.trim() || "";
    const password = pwInput?.value.trim() || "";
    const persistSession = persistInput ? persistInput.checked : true;

    if (!studentId || !password) {
      if (feedbackEl) {
        feedbackEl.textContent = "학번과 비밀번호를 모두 입력해 주세요.";
      }
      return;
    }

    const res = await chrome.runtime.sendMessage({
      type: "completePortalAuth",
      payload: { studentId, password, persistSession },
    });

    if (res?.success) {
      if (feedbackEl) {
        feedbackEl.textContent = persistSession
          ? "브라우저 세션에 연동되었습니다."
          : "이번 요청에 1회 사용하도록 설정되었습니다.";
      }
      cancelChangeBtn?.classList.add("hidden");
      await refreshStatus();
      if (isAuthMode) {
        window.close();
      }
    } else if (feedbackEl) {
      feedbackEl.textContent = res?.errorMessage || "연동 중 오류가 발생했습니다.";
    }
  });

  clearBtn?.addEventListener("click", async () => {
    const res = await chrome.runtime.sendMessage({ type: "deletePortalAccount" });
    if (feedbackEl) {
      feedbackEl.textContent = res?.success
        ? "연동을 해제했습니다."
        : "해제 중 오류가 발생했습니다.";
    }
    await refreshStatus();
  });
});
