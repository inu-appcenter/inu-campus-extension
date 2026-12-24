import {
  captureErpSessionMetadataInPage,
  classifyPortalError,
  ERP_HTTPS_ORIGIN,
  executeErpQueryInPage,
  isAllowedInuBrowseUrl,
  isAllowedScraperUrl,
  isHttpsErpDocument,
  isPortalLoginAlertMessage,
  isPortalLoginUrl,
  isPortalReadyUrl,
  PORTAL_LOGIN_URL,
  readPortalStudentIdInPage,
  SCRAPE_TIMEOUT_MS,
  submitPortalLoginInPage,
  type BrowserSnapshotOptions,
  type BrowserSnapshotResult,
  type ErpActionOptions,
  type ErpQueryExecutionResult,
  type PortalCredentials,
  type PortalDriver,
} from "@inu-appcenter/inu-action-core";
import { ChromeSessionCredentialStore } from "./credentialStore";
import { extractPageSnapshotInPage } from "./pageSnapshotScript";

const ERP_HTTPS_SSO_URL = `${ERP_HTTPS_ORIGIN}/com/SsoCtr/initPageWork.do?loginGbn=sso`;
const STARINU_SSO_CALLBACK_URL =
  "https://starinu.inu.ac.kr/common/user/ssoLogin.do?ssoGb=STARlnU";
const STARINU_SSO_LOGIN_URL = `${PORTAL_LOGIN_URL}?redirectUrl=${STARINU_SSO_CALLBACK_URL}`;

type ScrapeStep = "LOGIN" | "ERP_REDIRECT" | "ERP_QUERY";

/**
 * 인천대 포털 또는 ERP 브라우저 쿠키 세션이 활성 상태인지 확인합니다.
 */
export async function hasActivePortalBrowserSession(): Promise<boolean> {
  try {
    const [portalCookies, erpCookies] = await Promise.all([
      chrome.cookies.getAll({ domain: "portal.inu.ac.kr" }),
      chrome.cookies.getAll({ domain: "erp.inu.ac.kr" }),
    ]);
    const hasPortal = portalCookies.some(
      (c) =>
        c.name.toUpperCase().includes("JSESSIONID") ||
        c.name.toUpperCase().includes("ENVIEW") ||
        c.name.toUpperCase().includes("SSO"),
    );
    const hasErp = erpCookies.some(
      (c) =>
        c.name.toUpperCase().includes("JSESSIONID") ||
        c.name.toUpperCase().includes("WMONID"),
    );
    return hasPortal || hasErp;
  } catch {
    return false;
  }
}

/**
 * Service Worker 백그라운드 fetch로 ERP SSO 리다이렉트 체인
 * (erp.inu.ac.kr:8443 -> http://portal.inu.ac.kr:7780/enpass/login -> erp.inu.ac.kr:8443)을
 * 탭 네비게이션 없이 완료합니다.
 *
 * Chrome의 HTTPS-First Mode("이 사이트는 보안 연결을 지원하지 않습니다") 경고는
 * 탭이 평문 HTTP(7780/8881)로 이동할 때만 뜨므로, SSO 교환을 Service Worker fetch로 처리하면
 * 탭은 오직 HTTPS 문서(portal:444, erp:8443)만 방문하게 됩니다.
 */
async function establishErpSessionViaFetch(): Promise<{
  authenticated: boolean;
  finalUrl: string;
}> {
  try {
    const res = await fetch(ERP_HTTPS_SSO_URL, {
      method: "GET",
      credentials: "include",
      redirect: "follow",
    });
    const finalUrl = res.url || ERP_HTTPS_SSO_URL;
    const isUnauthenticated =
      finalUrl.includes("epTicket=LOG") ||
      isPortalLoginUrl(finalUrl) ||
      finalUrl.includes("/enpass/login");

    if (!isUnauthenticated && isHttpsErpDocument(finalUrl)) {
      return { authenticated: true, finalUrl };
    }
    return { authenticated: false, finalUrl };
  } catch {
    return { authenticated: false, finalUrl: ERP_HTTPS_SSO_URL };
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const activeScrapeCancellers = new Set<() => void>();

/**
 * 진행 중인 백그라운드 포털/스냅샷 조회 탭을 모두 닫고 대기 중인 Promise를 중단한다.
 */
export function cancelActivePortalScrapes(): number {
  const cancellers = Array.from(activeScrapeCancellers);
  activeScrapeCancellers.clear();
  for (const cancel of cancellers) {
    try {
      cancel();
    } catch {
      // 개별 정리 오류는 나머지 취소를 막지 않는다
    }
  }
  return cancellers.length;
}

function makeCancelledScrapeError(): Error & { code: string } {
  const err = new Error("사용자가 조회를 중단했어요.") as Error & { code: string };
  err.code = "ACTION_CANCELLED";
  return err;
}

async function readLastPortalAlert(tabId: number): Promise<string> {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: () => {
        const win = window as unknown as Record<string, unknown>;
        return typeof win.__unidormPortalLastAlert === "string"
          ? win.__unidormPortalLastAlert
          : "";
      },
    });
    return String(results[0]?.result || "");
  } catch {
    return "";
  }
}

/**
 * Chrome Extension MV3용 포털/ERP 스크레이퍼 드라이버.
 *
 * 1. Service Worker fetch로 HTTPS ERP SSO 세션을 먼저 시도합니다(평문 HTTP 탭 이동 차단).
 * 2. 미로그인 상태이면 HTTPS 포털 로그인 페이지(portal.inu.ac.kr:444)에서 로그인한 뒤,
 *    다시 Service Worker fetch로 7780 SSO 티켓 교환을 완료하고 HTTPS ERP 문서로 이동합니다.
 * 3. erp.inu.ac.kr:8443 도달 시 @unidorm/portal-agent-core의 executeErpQueryInPage를 MAIN world에서 실행합니다.
 */
export class ChromePortalDriver implements PortalDriver {
  private inflightPromise: Promise<string> | null = null;
  private inflightKey: string | null = null;

  async verifyPortalLogin(
    creds: PortalCredentials,
  ): Promise<
    | { ok: true; studentId: string }
    | { ok: false; errorCode: string; errorMessage: string }
  > {
    const studentId = creds.studentId?.trim() || "";
    const password = creds.password?.trim() || "";
    if (!studentId || !password) {
      return {
        ok: false,
        errorCode: "INVALID_CREDENTIALS",
        errorMessage: "학번과 비밀번호를 모두 입력해 주세요.",
      };
    }

    const tab = await chrome.tabs.create({
      url: PORTAL_LOGIN_URL,
      active: false,
    });
    const tabId = tab.id;
    if (tabId === undefined) {
      return {
        ok: false,
        errorCode: "PORTAL_TAB_ERROR",
        errorMessage: "포털 로그인 확인 탭을 생성하지 못했습니다.",
      };
    }

    return new Promise((resolve) => {
      let settled = false;
      let loginInjected = false;
      let alertPollTimer: ReturnType<typeof setInterval> | null = null;

      const cleanup = () => {
        if (timeoutTimer) clearTimeout(timeoutTimer);
        if (alertPollTimer) {
          clearInterval(alertPollTimer);
          alertPollTimer = null;
        }
        chrome.webNavigation.onCompleted.removeListener(onCompleted);
        chrome.tabs.onRemoved.removeListener(onTabRemoved);
        chrome.tabs.remove(tabId).catch(() => {});
      };

      const finish = (
        res:
          | { ok: true; studentId: string }
          | { ok: false; errorCode: string; errorMessage: string },
      ) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(res);
      };

      const timeoutTimer = setTimeout(() => {
        finish({
          ok: false,
          errorCode: "LOGIN_TIMEOUT",
          errorMessage: "포털 로그인 확인 시간이 초과되었습니다. 잠시 후 다시 시도해 주세요.",
        });
      }, 20_000);

      const onTabRemoved = (removedTabId: number) => {
        if (removedTabId === tabId && !settled) {
          finish({
            ok: false,
            errorCode: "AUTH_CANCELLED",
            errorMessage: "포털 로그인 확인 중 탭이 닫혔습니다.",
          });
        }
      };

      const onCompleted = async (
        details: chrome.webNavigation.WebNavigationFramedCallbackDetails,
      ) => {
        if (details.tabId !== tabId || details.frameId !== 0 || settled) return;
        const url = details.url;

        if (!isAllowedScraperUrl(url)) {
          finish({
            ok: false,
            errorCode: "UNAUTHORIZED_TARGET",
            errorMessage: "허가되지 않은 외부 도메인으로 이동했습니다.",
          });
          return;
        }

        if (isPortalLoginUrl(url)) {
          if (loginInjected) return;
          loginInjected = true;
          try {
            await chrome.scripting.executeScript({
              target: { tabId },
              world: "MAIN",
              func: submitPortalLoginInPage,
              args: [studentId, password],
            });
            alertPollTimer = setInterval(async () => {
              if (settled) return;
              const alertText = await readLastPortalAlert(tabId);
              if (alertText && isPortalLoginAlertMessage(alertText)) {
                finish({
                  ok: false,
                  errorCode: classifyPortalError(alertText),
                  errorMessage: alertText,
                });
              }
            }, 500);
          } catch (err) {
            finish({
              ok: false,
              errorCode: "LOGIN_SCRIPT_ERROR",
              errorMessage:
                err instanceof Error ? err.message : "포털 로그인 확인에 실패했습니다.",
            });
          }
          return;
        }

        if (isPortalReadyUrl(url)) {
          let resolvedSid = studentId;
          try {
            const sidResults = await chrome.scripting.executeScript({
              target: { tabId },
              world: "MAIN",
              func: readPortalStudentIdInPage,
            });
            const detected = String(sidResults[0]?.result || "").trim();
            if (detected) resolvedSid = detected;
          } catch {
            // 입력된 학번 유지
          }
          finish({ ok: true, studentId: resolvedSid });
        }
      };

      chrome.webNavigation.onCompleted.addListener(onCompleted);
      chrome.tabs.onRemoved.addListener(onTabRemoved);
    });
  }

  async executeErpAction(options: ErpActionOptions): Promise<string> {
    const dedupeKey = `${options.creds?.studentId || "session"}:${options.actionId || "DEFAULT"}`;
    if (this.inflightPromise && this.inflightKey === dedupeKey) {
      return this.inflightPromise;
    }

    const promise = this.runScrape(options).finally(() => {
      if (this.inflightPromise === promise) {
        this.inflightPromise = null;
        this.inflightKey = null;
      }
    });

    this.inflightPromise = promise;
    this.inflightKey = dedupeKey;
    return promise;
  }

  private async runScrape(options: ErpActionOptions): Promise<string> {
    const preflight = await establishErpSessionViaFetch();
    const initialUrl = preflight.authenticated
      ? preflight.finalUrl
      : PORTAL_LOGIN_URL;
    let step: ScrapeStep = preflight.authenticated ? "ERP_REDIRECT" : "LOGIN";
    let loginInjected = false;
    let resolvedStudentId =
      options.creds?.studentId ||
      (await ChromeSessionCredentialStore.getLastKnownStudentId());

    const tab = await chrome.tabs.create({
      url: initialUrl,
      active: false,
    });

    const tabId = tab.id;
    if (tabId === undefined) {
      throw new Error("백그라운드 포털 조회 탭을 생성하지 못했습니다.");
    }

    return new Promise<string>((resolve, reject) => {
      let settled = false;
      let alertPollTimer: ReturnType<typeof setInterval> | null = null;

      const cancel = () => {
        finishReject(makeCancelledScrapeError());
      };

      const cleanup = () => {
        activeScrapeCancellers.delete(cancel);
        if (timeoutTimer) clearTimeout(timeoutTimer);
        if (alertPollTimer) {
          clearInterval(alertPollTimer);
          alertPollTimer = null;
        }
        chrome.webNavigation.onCommitted.removeListener(onCommitted);
        chrome.webNavigation.onCompleted.removeListener(onCompleted);
        chrome.tabs.onRemoved.removeListener(onTabRemoved);
        chrome.tabs.remove(tabId).catch(() => {});
      };

      activeScrapeCancellers.add(cancel);

      const finishResolve = (data: string) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(data);
      };

      const finishReject = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };

      const timeoutTimer = setTimeout(() => {
        finishReject(new Error("포털 ERP 정보 조회 시간 초과 (35초)"));
      }, SCRAPE_TIMEOUT_MS);

      const onTabRemoved = (removedTabId: number) => {
        if (removedTabId === tabId && !settled) {
          finishReject(new Error("포털 조회 탭이 예기치 않게 닫혔습니다."));
        }
      };

      const onCommitted = (
        details: chrome.webNavigation.WebNavigationTransitionCallbackDetails,
      ) => {
        if (details.tabId !== tabId || details.frameId !== 0 || settled) return;
        if (!isAllowedScraperUrl(details.url)) {
          finishReject(new Error("허가되지 않은 외부 도메인으로 리다이렉트되었습니다."));
          return;
        }

        if (isHttpsErpDocument(details.url)) {
          chrome.scripting
            .executeScript({
              target: { tabId },
              world: "MAIN",
              func: captureErpSessionMetadataInPage,
            })
            .catch(() => {});
        }
      };

      const onCompleted = async (
        details: chrome.webNavigation.WebNavigationFramedCallbackDetails,
      ) => {
        if (details.tabId !== tabId || details.frameId !== 0 || settled) return;
        const url = details.url;

        if (!isAllowedScraperUrl(url)) {
          finishReject(new Error("허가되지 않은 외부 도메인으로 이동했습니다."));
          return;
        }

        // 포털 로그인 페이지 도달
        if (isPortalLoginUrl(url)) {
          step = "LOGIN";
          if (!options.creds) {
            finishReject(
              new Error(
                "포털 로그인이 필요합니다. 인천대 포털에 로그인하거나 포털 계정을 연동해 주세요.",
              ),
            );
            return;
          }
          if (loginInjected) return;
          loginInjected = true;

          try {
            await chrome.scripting.executeScript({
              target: { tabId },
              world: "MAIN",
              func: submitPortalLoginInPage,
              args: [options.creds.studentId, options.creds.password],
            });

            alertPollTimer = setInterval(async () => {
              if (settled || step !== "LOGIN") return;
              const alertText = await readLastPortalAlert(tabId);
              if (alertText && isPortalLoginAlertMessage(alertText)) {
                finishReject(
                  new Error(alertText || "포털 로그인에 실패했습니다."),
                );
              }
            }, 500);
          } catch (err) {
            finishReject(
              err instanceof Error
                ? err
                : new Error("포털 로그인 스크립트 주입 실패"),
            );
          }
          return;
        }

        // 포털 로그인 완료 -> Service Worker fetch로 7780 SSO 교환 후 HTTPS ERP로 이동
        if (step === "LOGIN" && isPortalReadyUrl(url)) {
          if (alertPollTimer) {
            clearInterval(alertPollTimer);
            alertPollTimer = null;
          }
          try {
            const sidResults = await chrome.scripting.executeScript({
              target: { tabId },
              world: "MAIN",
              func: readPortalStudentIdInPage,
            });
            const detectedSid = String(sidResults[0]?.result || "").trim();
            if (detectedSid) {
              resolvedStudentId = detectedSid;
              await ChromeSessionCredentialStore.setLastKnownStudentId(
                detectedSid,
              );
            }
          } catch {
            // 학번 추출 실패 시 기존 학번 유지
          }

          step = "ERP_REDIRECT";
          const ssoResult = await establishErpSessionViaFetch();
          if (settled) return;

          await chrome.tabs.update(tabId, {
            url: ssoResult.authenticated ? ssoResult.finalUrl : ERP_HTTPS_SSO_URL,
          });
          return;
        }

        // HTTPS ERP 문서 도달 -> SSV 조회 실행
        if (step === "ERP_REDIRECT" && isHttpsErpDocument(url)) {
          step = "ERP_QUERY";
          await delay(1500);
          if (settled) return;

          try {
            const execResults = await chrome.scripting.executeScript({
              target: { tabId },
              world: "MAIN",
              func: executeErpQueryInPage,
              args: [
                {
                  actionId: options.actionId || "PORTAL_GET_ACADEMIC_RECORD",
                  studentId: resolvedStudentId,
                  target: options.target || {},
                },
              ],
            });

            const queryResult = execResults[0]?.result as
              | ErpQueryExecutionResult
              | undefined;
            if (queryResult?.ok) {
              finishResolve(queryResult.data);
            } else {
              finishReject(
                new Error(queryResult?.message || "ERP 조회 중 오류가 발생했습니다."),
              );
            }
          } catch (err) {
            finishReject(
              err instanceof Error ? err : new Error("ERP 조회 스크립트 실행 실패"),
            );
          }
        }
      };

      chrome.webNavigation.onCommitted.addListener(onCommitted);
      chrome.webNavigation.onCompleted.addListener(onCompleted);
      chrome.tabs.onRemoved.addListener(onTabRemoved);
    });
  }

  /**
   * 백그라운드 비활성 탭으로 인천대학교 공식 페이지를 열어 텍스트·링크 스냅샷을 추출합니다.
   * 포털 통합 로그인(SSO) 벽을 만나면 저장된 자격증명으로 1회 로그인을 시도한 뒤 원래 URL로 복귀합니다.
   */
  async captureBrowserSnapshot(
    options: BrowserSnapshotOptions,
  ): Promise<BrowserSnapshotResult> {
    if (!isAllowedInuBrowseUrl(options.url)) {
      throw new Error("인천대학교 공식 도메인(*.inu.ac.kr)만 탐색할 수 있습니다.");
    }

    const tab = await chrome.tabs.create({
      url: options.url,
      active: false,
    });
    const tabId = tab.id;
    if (tabId === undefined) {
      throw new Error("백그라운드 탐색 탭을 생성하지 못했습니다.");
    }

    return new Promise((resolve, reject) => {
      let settled = false;
      let loginSubmitted = false;
      let ssoRedirectInitiated = false;
      let redirectedBackAfterLogin = false;

      const cancel = () => {
        finishReject(makeCancelledScrapeError());
      };

      const cleanup = () => {
        activeScrapeCancellers.delete(cancel);
        clearTimeout(timeoutId);
        chrome.webNavigation.onCompleted.removeListener(onCompleted);
        chrome.tabs.onRemoved.removeListener(onTabRemoved);
        chrome.tabs.remove(tabId).catch(() => {});
      };

      activeScrapeCancellers.add(cancel);

      const finishResolve = (result: BrowserSnapshotResult) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(result);
      };

      const finishReject = (err: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      };

      const timeoutId = setTimeout(() => {
        finishReject(new Error("페이지 탐색 시간이 초과되었습니다."));
      }, SCRAPE_TIMEOUT_MS);

      const onTabRemoved = (removedTabId: number) => {
        if (removedTabId === tabId && !settled) {
          finishReject(new Error("백그라운드 탐색 탭이 닫혔습니다."));
        }
      };

      const onCompleted = async (
        details: chrome.webNavigation.WebNavigationFramedCallbackDetails,
      ) => {
        if (settled || details.tabId !== tabId || details.frameId !== 0) {
          return;
        }
        const url = details.url || "";
        if (!url || url.startsWith("about:") || url.startsWith("data:")) {
          return;
        }
        if (!isAllowedInuBrowseUrl(url)) {
          finishReject(new Error("허용되지 않은 외부 도메인으로 이동했습니다."));
          return;
        }
        if (
          !isPortalLoginUrl(url) &&
          (new URL(url).pathname.includes("/common/user/ssoLogin.do") ||
            new URL(url).pathname.includes("/enpass/login"))
        ) {
          return;
        }

        if (isPortalLoginUrl(url)) {
          if (!options.creds || loginSubmitted) {
            finishResolve({
              url,
              title: "인천대학교 통합로그인",
              text: "",
              links: [],
              authRequired: true,
            });
            return;
          }

          loginSubmitted = true;
          try {
            await chrome.scripting.executeScript({
              target: { tabId },
              world: "MAIN",
              func: submitPortalLoginInPage,
              args: [options.creds.studentId, options.creds.password],
            });
          } catch {
            finishResolve({
              url,
              title: "인천대학교 통합로그인",
              text: "",
              links: [],
              authRequired: true,
            });
          }
          return;
        }

        if (
          (loginSubmitted || ssoRedirectInitiated) &&
          !redirectedBackAfterLogin &&
          isPortalReadyUrl(url) &&
          url !== options.url
        ) {
          redirectedBackAfterLogin = true;
          const isStarinu =
            options.authDomain === "STARINU" ||
            options.url.includes("starinu.inu.ac.kr");
          await chrome.tabs.update(tabId, {
            url: isStarinu ? STARINU_SSO_CALLBACK_URL : options.url,
          });
          return;
        }

        if (
          (loginSubmitted || ssoRedirectInitiated) &&
          !redirectedBackAfterLogin &&
          url.includes("starinu.inu.ac.kr/index.do") &&
          !options.url.includes("starinu.inu.ac.kr/index.do")
        ) {
          redirectedBackAfterLogin = true;
          await chrome.tabs.update(tabId, { url: options.url });
          return;
        }

        await delay(1500);
        if (settled) return;

        try {
          const results = await chrome.scripting.executeScript({
            target: { tabId },
            world: "MAIN",
            func: extractPageSnapshotInPage,
            args: [6000, 60],
          });
          const snapshot = results[0]?.result as
            | BrowserSnapshotResult
            | undefined;
          if (!snapshot) {
            finishReject(new Error("페이지 스냅샷을 추출하지 못했습니다."));
            return;
          }
          if (snapshot.authRequired && options.creds && !ssoRedirectInitiated && !loginSubmitted) {
            ssoRedirectInitiated = true;
            const ssoUrl =
              options.authDomain === "STARINU" ||
              options.url.includes("starinu.inu.ac.kr")
                ? STARINU_SSO_LOGIN_URL
                : PORTAL_LOGIN_URL;
            await chrome.tabs.update(tabId, { url: ssoUrl });
            return;
          }
          finishResolve(snapshot);
        } catch (err) {
          finishReject(
            err instanceof Error
              ? err
              : new Error("페이지 스냅샷 스크립트 실행 실패"),
          );
        }
      };

      chrome.webNavigation.onCompleted.addListener(onCompleted);
      chrome.tabs.onRemoved.addListener(onTabRemoved);
    });
  }
}
