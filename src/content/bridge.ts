import {
  INU_EXTENSION_BRIDGE_CHANNEL,
  SUPPORTED_EXTENSION_BRIDGE_CHANNELS,
} from "@inu-appcenter/inu-action-core";

interface WebToExtMessage {
  channel: string;
  direction: "web-to-ext";
  type: string;
  requestId?: string;
  payload?: unknown;
}

function isSupportedChannel(channel: unknown): channel is string {
  return (
    typeof channel === "string" &&
    (SUPPORTED_EXTENSION_BRIDGE_CHANNELS as readonly string[]).includes(channel)
  );
}

function markExtensionReady(): void {
  const version = chrome.runtime.getManifest().version;
  const root = document.documentElement;
  if (root) {
    root.dataset.inuCampusExtension = "1";
    root.dataset.inuCampusExtensionVersion = version;
    // 하위 호환용 레거시 마커 유지
    root.dataset.unidormExtension = "1";
    root.dataset.unidormExtensionVersion = version;
  }
  window.dispatchEvent(
    new CustomEvent("inuCampusExtensionReady", { detail: { version } }),
  );
  window.dispatchEvent(
    new CustomEvent("unidormExtensionReady", { detail: { version } }),
  );
}

markExtensionReady();
if (document.readyState === "loading") {
  window.addEventListener("DOMContentLoaded", markExtensionReady, { once: true });
}

// Background에서 온디맨드 인증 완료 등을 현재 웹 탭으로 알릴 때 브로드캐스트
chrome.runtime.onMessage.addListener((message) => {
  if (!message || typeof message !== "object") return;
  if (message.type === "portalAuthCompleted") {
    window.postMessage(
      {
        channel: INU_EXTENSION_BRIDGE_CHANNEL,
        direction: "ext-to-web",
        type: "portalAuthCompleted",
        success: Boolean(message.success),
        data: message.data,
      },
      window.location.origin,
    );
  }
});

window.addEventListener("message", (event: MessageEvent) => {
  if (event.source !== window) return;
  if (event.origin !== window.location.origin) return;

  const data = event.data as Partial<WebToExtMessage> | null;
  if (
    !data ||
    typeof data !== "object" ||
    !isSupportedChannel(data.channel) ||
    data.direction !== "web-to-ext" ||
    typeof data.type !== "string"
  ) {
    return;
  }

  const replyChannel = data.channel;

  // Ping 요청은 Service Worker를 깨우지 않고 즉시 응답
  if (data.type === "ping") {
    window.postMessage(
      {
        channel: replyChannel,
        direction: "ext-to-web",
        type: "pingResult",
        requestId: data.requestId,
        success: true,
        data: {
          installed: true,
          version: chrome.runtime.getManifest().version,
        },
      },
      window.location.origin,
    );
    return;
  }

  chrome.runtime.sendMessage(
    {
      type: data.type,
      requestId: data.requestId,
      payload: data.payload,
    },
    (response) => {
      const runtimeError = chrome.runtime.lastError;
      if (runtimeError) {
        window.postMessage(
          {
            channel: replyChannel,
            direction: "ext-to-web",
            type: `${data.type}Result`,
            requestId: data.requestId,
            success: false,
            errorCode: "EXTENSION_RUNTIME_ERROR",
            errorMessage:
              runtimeError.message || "확장 프로그램 통신 중 오류가 발생했습니다.",
          },
          window.location.origin,
        );
        return;
      }

      window.postMessage(
        {
          channel: replyChannel,
          direction: "ext-to-web",
          ...(response || {
            type: `${data.type}Result`,
            success: false,
            errorCode: "EMPTY_RESPONSE",
            errorMessage: "확장 프로그램으로부터 응답을 받지 못했습니다.",
          }),
          ...(data.requestId ? { requestId: data.requestId } : {}),
        },
        window.location.origin,
      );
    },
  );
});
