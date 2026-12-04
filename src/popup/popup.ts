async function refreshStatus(): Promise<void> {
  const linkedEl = document.getElementById("status-linked");
  const sidEl = document.getElementById("status-student-id");
  const cookieEl = document.getElementById("status-cookie");

  try {
    const res = await chrome.runtime.sendMessage({ type: "getExtensionStatus" });
    const data = res?.data || {};
    if (linkedEl) {
      linkedEl.textContent = data.linked ? "연동됨" : "미연동";
    }
    if (sidEl) {
      sidEl.textContent = data.studentId || "-";
    }
    if (cookieEl) {
      cookieEl.textContent = data.hasBrowserSession ? "활성" : "없음";
    }
  } catch {
    if (linkedEl) linkedEl.textContent = "상태 조회 실패";
  }
}

document.addEventListener("DOMContentLoaded", () => {
  void refreshStatus();

  const params = new URLSearchParams(window.location.search);
  const isAuthMode = params.get("mode") === "auth";

  const form = document.getElementById("portal-auth-form") as HTMLFormElement | null;
  const sidInput = document.getElementById("input-student-id") as HTMLInputElement | null;
  const pwInput = document.getElementById("input-password") as HTMLInputElement | null;
  const persistInput = document.getElementById("input-persist-session") as HTMLInputElement | null;
  const openPortalBtn = document.getElementById("btn-open-portal");
  const clearBtn = document.getElementById("btn-clear-session");
  const feedbackEl = document.getElementById("feedback");

  if (isAuthMode) {
    sidInput?.focus();
  }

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
      await refreshStatus();
      if (isAuthMode) {
        window.close();
      }
    } else if (feedbackEl) {
      feedbackEl.textContent = res?.errorMessage || "연동 중 오류가 발생했습니다.";
    }
  });

  openPortalBtn?.addEventListener("click", async () => {
    await chrome.runtime.sendMessage({ type: "openPortalLoginTab" });
  });

  clearBtn?.addEventListener("click", async () => {
    const res = await chrome.runtime.sendMessage({ type: "deletePortalAccount" });
    if (feedbackEl) {
      feedbackEl.textContent = res?.success
        ? "저장된 세션 자격증명을 삭제했습니다."
        : "삭제 중 오류가 발생했습니다.";
    }
    await refreshStatus();
  });
});
