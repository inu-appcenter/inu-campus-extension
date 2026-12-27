interface ExtensionStatusData {
  linked?: boolean;
  hasCredentials?: boolean;
  studentId?: string;
  expiresAt?: number | null;
  persistent?: boolean;
  agentLoggedIn?: boolean;
}

function formatSessionMode(data: ExtensionStatusData): string {
  if (data.persistent === true) return "유지 중";
  if (data.expiresAt && typeof data.expiresAt === "number") {
    const diffMs = data.expiresAt - Date.now();
    if (diffMs <= 0) return "만료됨";
    const mins = Math.max(1, Math.ceil(diffMs / 60_000));
    return `약 ${mins}분 후 만료`;
  }
  return "1회성 사용";
}

function setFeedback(
  el: HTMLElement | null,
  message: string,
  tone: "normal" | "error" | "success" = "normal",
): void {
  if (!el) return;
  el.textContent = message;
  el.classList.remove("error", "success");
  if (tone === "error") el.classList.add("error");
  if (tone === "success") el.classList.add("success");
}

async function refreshStatus(): Promise<ExtensionStatusData> {
  const linkedEl = document.getElementById("status-linked");
  const sidEl = document.getElementById("status-student-id");
  const expiresRow = document.getElementById("row-expires-at");
  const expiresEl = document.getElementById("status-expires-at");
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
    if (expiresRow && expiresEl) {
      if (isLinked) {
        expiresRow.classList.remove("hidden");
        expiresEl.textContent = formatSessionMode(data);
      } else {
        expiresRow.classList.add("hidden");
        expiresEl.textContent = "-";
      }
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
  const sidInput = document.getElementById("input-student-id") as HTMLInputElement | null;
  const pwInput = document.getElementById("input-password") as HTMLInputElement | null;
  const persistInput = document.getElementById("input-persist-session") as HTMLInputElement | null;
  const submitBtn = document.getElementById("btn-submit-auth") as HTMLButtonElement | null;
  const clearBtn = document.getElementById("btn-clear-session") as HTMLButtonElement | null;
  const feedbackEl = document.getElementById("feedback");

  const statusData = await refreshStatus();

  if (isAuthMode && !statusData.linked) {
    sidInput?.focus();
  }

  form?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const studentId = sidInput?.value.trim() || "";
    const password = pwInput?.value.trim() || "";
    const persistSession = persistInput ? persistInput.checked : true;

    if (!studentId || !password) {
      setFeedback(feedbackEl, "학번과 비밀번호를 모두 입력해 주세요.", "error");
      return;
    }

    if (submitBtn) {
      submitBtn.disabled = true;
      submitBtn.textContent = "포털 로그인 확인 중...";
    }
    setFeedback(feedbackEl, "인천대 포털 로그인을 확인하고 있습니다...", "normal");

    try {
      const res = await chrome.runtime.sendMessage({
        type: "completePortalAuth",
        payload: { studentId, password, persistSession },
      });

      if (res?.success) {
        if (pwInput) pwInput.value = "";
        setFeedback(
          feedbackEl,
          persistSession
            ? "이 브라우저에 로그인을 유지합니다."
            : "이번 요청에 1회 사용하도록 설정했습니다.",
          "success",
        );
        await refreshStatus();
        if (isAuthMode) {
          window.close();
        }
      } else {
        setFeedback(
          feedbackEl,
          res?.errorMessage || "연동 중 오류가 발생했습니다.",
          "error",
        );
      }
    } catch {
      setFeedback(
        feedbackEl,
        "확장 프로그램과 통신하지 못했습니다. 다시 시도해 주세요.",
        "error",
      );
    } finally {
      if (submitBtn) {
        submitBtn.disabled = false;
        submitBtn.textContent = "연동하고 계속하기";
      }
    }
  });

  clearBtn?.addEventListener("click", async () => {
    if (clearBtn) clearBtn.disabled = true;
    try {
      const res = await chrome.runtime.sendMessage({ type: "deletePortalAccount" });
      setFeedback(
        feedbackEl,
        res?.success ? "연동을 해제했습니다." : "해제 중 오류가 발생했습니다.",
        res?.success ? "success" : "error",
      );
      await refreshStatus();
    } finally {
      if (clearBtn) clearBtn.disabled = false;
    }
  });
});
