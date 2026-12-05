import type { BrowserSnapshotLink, BrowserSnapshotResult } from "@inu-appcenter/inu-action-core";

/**
 * In-page function executed via chrome.scripting.executeScript inside a background INU tab.
 * Must remain self-contained (no external closures) so Chrome can serialize it cleanly.
 */
export function extractPageSnapshotInPage(
  maxChars = 6000,
  maxLinks = 30,
): BrowserSnapshotResult {
  const currentUrl = window.location.href;
  const title = (document.title || "").replace(/\s+/g, " ").trim();
  const bodyTextRaw = document.body?.innerText || "";
  const bodyTextNorm = bodyTextRaw
    .split(/\r?\n/)
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");

  const lowerUrl = currentUrl.toLowerCase();
  const hasPasswordInput = Boolean(
    document.querySelector('input[type="password"]'),
  );
  const isLoginWall =
    lowerUrl.includes("login.face") ||
    lowerUrl.includes("/enpass/login") ||
    lowerUrl.includes("login.do") ||
    lowerUrl.includes("sso/login") ||
    (hasPasswordInput &&
      (title.includes("로그인") || bodyTextNorm.includes("통합로그인")) &&
      bodyTextNorm.length < 700);

  if (isLoginWall) {
    return {
      url: currentUrl,
      title,
      text: "",
      links: [],
      authRequired: true,
    };
  }

  // Redact obvious personal identifiers (RRN, mobile phone numbers) before leaving the browser
  const redactedText = bodyTextNorm
    .replace(/\b\d{6}-[1-4]\d{6}\b/g, "[주민등록번호 마스킹]")
    .replace(/\b01[016789]-?\d{3,4}-?\d{4}\b/g, "[연락처 마스킹]");

  const cappedText =
    redactedText.length > maxChars
      ? `${redactedText.slice(0, maxChars)}\n...(이하 생략)`
      : redactedText;

  const links: BrowserSnapshotLink[] = [];
  const seen = new Set<string>();
  const anchors = Array.from(document.querySelectorAll("a[href]"));
  for (const a of anchors) {
    if (links.length >= maxLinks) break;
    const rawHref = (a.getAttribute("href") || "").trim();
    if (
      !rawHref ||
      rawHref.startsWith("#") ||
      rawHref.startsWith("javascript:") ||
      rawHref.startsWith("mailto:") ||
      rawHref.startsWith("tel:")
    ) {
      continue;
    }
    try {
      const resolved = new URL(rawHref, currentUrl);
      if (resolved.protocol !== "https:" && resolved.protocol !== "http:") {
        continue;
      }
      const host = resolved.hostname.toLowerCase();
      if (host !== "inu.ac.kr" && !host.endsWith(".inu.ac.kr")) {
        continue;
      }
      const hrefStr = resolved.toString();
      if (seen.has(hrefStr)) continue;
      seen.add(hrefStr);
      const linkText = (a.textContent || "").replace(/\s+/g, " ").trim();
      links.push({
        text: (linkText || hrefStr).slice(0, 80),
        url: hrefStr,
      });
    } catch {
      // ignore malformed URL
    }
  }

  return {
    url: currentUrl,
    title,
    text: cappedText,
    links,
    authRequired: false,
  };
}
