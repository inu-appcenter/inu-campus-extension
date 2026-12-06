/**
 * 에이전트 브라우저용 페이지 스크립트.
 *
 * chrome.scripting.executeScript로 페이지 안에서 실행된다. Chrome이 함수 본문만 직렬화하므로
 * 각 함수는 바깥 변수나 import를 쓰면 안 된다(완전히 자기완결적이어야 함).
 *
 * 요소 번호: 조작 가능한 요소마다 data-inu-ref="eN" 속성을 붙이고, 서버/모델은 이 번호로 요소를 가리킨다.
 */

export interface AgentPageElement {
  ref: string;
  kind: "link" | "button" | "input" | "textarea" | "select" | "checkbox" | "radio" | "password";
  name: string;
  href?: string;
  js?: boolean;
  value?: string;
  options?: { text: string; value: string }[];
  checked?: boolean;
  submit?: boolean;
  formMethod?: string;
  field?: string;
  disabled?: boolean;
  nav?: boolean;
}

export interface AgentPageSnapshot {
  url: string;
  title: string;
  text: string;
  elements: AgentPageElement[];
  dialogs: string[];
  loginWall: boolean;
  loginLink?: string;
}

export const AGENT_WINDOW_MARK = "inu-agent-browser";

/** 페이지 본문과 번호 붙은 조작 요소를 뽑는다. */
export function snapshotAgentPageInPage(maxChars = 30000, maxElements = 400): AgentPageSnapshot {
  const MARK = "inu-agent-browser";
  const NAV_TAGS = new Set(["NAV", "HEADER", "FOOTER", "ASIDE"]);
  const NAV_ATTR =
    /(^|[\s_-])(gnb|lnb|snb|tnb|nav|navi|navigation|menu|allmenu|header|footer|sitemap|skip|quick|util|family|breadcrumb|location|top_?menu|side_?menu|sub_?menu|mobile_?menu|banner|popup|lang)([\s_-]|$)/i;
  const MAIN_ATTR = /(^|[\s_-])(contents?|container_?sub|sub_?content|main|article|board|bbs|view)([\s_-]|$)/i;
  const clean = (s: string | null | undefined) => (s || "").replace(/\s+/g, " ").trim();
  const redact = (s: string) =>
    s
      .replace(/\b\d{6}-[1-4]\d{6}\b/g, "[주민등록번호 마스킹]")
      .replace(/\b01[016789]-?\d{3,4}-?\d{4}\b/g, "[연락처 마스킹]")
      .replace(/([가-힣]{2,4})\s*(?:\([^)]{1,15}\))?\s*님(?=\s*(?:환영|안녕|로그아웃|마이페이지|\||$))/g, "[사용자]님")
      .replace(/\b(?:19|20)\d{7}\b/g, "[학번 마스킹]");

  // 페이지 알림창(alert/confirm) 기록은 window.name에 쌓여 있다 (dialogHook 참고)
  const dialogs: string[] = [];
  try {
    const raw = String(window.top?.name || "");
    if (raw.startsWith(MARK)) {
      const idx = raw.indexOf("|");
      if (idx >= 0) {
        const parsed = JSON.parse(raw.slice(idx + 1) || "[]");
        if (Array.isArray(parsed)) dialogs.push(...parsed.map((d) => String(d)));
      }
      window.top!.name = MARK;
    }
  } catch {
    // 무시
  }

  // 같은 출처 iframe까지 포함한 문서 목록
  const docs: Document[] = [document];
  const collectFrames = (doc: Document, depth: number) => {
    if (depth > 3) return;
    for (const frame of Array.from(doc.querySelectorAll("iframe, frame"))) {
      try {
        const fdoc = (frame as HTMLIFrameElement).contentDocument;
        if (fdoc && fdoc.body) {
          docs.push(fdoc);
          collectFrames(fdoc, depth + 1);
        }
      } catch {
        // 다른 출처 프레임은 건너뜀
      }
    }
  };
  collectFrames(document, 0);

  const isVisible = (el: Element): boolean => {
    const h = el as HTMLElement;
    if (h.hidden) return false;
    const view = el.ownerDocument.defaultView;
    const style = view ? view.getComputedStyle(h) : null;
    if (style && (style.display === "none" || style.visibility === "hidden")) return false;
    if (typeof h.getClientRects === "function" && h.getClientRects().length === 0) {
      // jsdom 등 레이아웃 없는 환경에서는 getClientRects가 항상 비어 있으므로 offsetParent로 한 번 더 본다
      const hasLayout = typeof (h as any).offsetWidth === "number" && (h.ownerDocument.body as any)?.offsetWidth > 0;
      if (hasLayout) return false;
    }
    return true;
  };
  const inNav = (el: Element): boolean => {
    for (let cur: Element | null = el; cur; cur = cur.parentElement) {
      if (NAV_TAGS.has(cur.tagName)) return true;
      const role = cur.getAttribute("role");
      if (role === "navigation" || role === "banner" || role === "contentinfo") return true;
      const attr = `${cur.id || ""} ${typeof cur.className === "string" ? cur.className : ""}`;
      if (NAV_ATTR.test(attr) && !MAIN_ATTR.test(attr)) return true;
    }
    return false;
  };
  const labelFor = (el: Element): string => {
    const doc = el.ownerDocument;
    const id = el.getAttribute("id");
    if (id) {
      try {
        const lab = doc.querySelector(`label[for="${(window as any).CSS?.escape ? CSS.escape(id) : id}"]`);
        if (lab) return clean(lab.textContent);
      } catch {
        // 무시
      }
    }
    const parentLabel = el.closest("label");
    return parentLabel ? clean(parentLabel.textContent) : "";
  };
  // 동의 체크박스처럼 실제 input은 숨기고 꾸민 라벨만 보여 주는 경우: 라벨이 보이면 조작 대상으로 본다
  const isStyledToggle = (el: Element): boolean => {
    if (el.tagName !== "INPUT") return false;
    const type = ((el as HTMLInputElement).type || "").toLowerCase();
    if (type !== "checkbox" && type !== "radio") return false;
    const labels: Element[] = [];
    const parentLabel = el.closest("label");
    if (parentLabel) labels.push(parentLabel);
    const id = el.getAttribute("id");
    if (id) {
      try {
        labels.push(...Array.from(el.ownerDocument.querySelectorAll(`label[for="${(window as any).CSS?.escape ? CSS.escape(id) : id}"]`)));
      } catch {
        // 무시
      }
    }
    return labels.some((lab) => isVisible(lab) && clean(lab.textContent).length > 0);
  };

  // 이전 번호 지우기
  for (const doc of docs) {
    for (const old of Array.from(doc.querySelectorAll("[data-inu-ref]"))) old.removeAttribute("data-inu-ref");
  }

  const selector = [
    "a[href]", "button", "input", "select", "textarea",
    "[role=button]", "[role=link]", "[role=tab]", "[role=menuitem]", "[role=checkbox]", "[onclick]",
  ].join(",");
  const mainEls: AgentPageElement[] = [];
  const navEls: AgentPageElement[] = [];
  const tagged: { el: Element; item: AgentPageElement }[] = [];
  const seenHref = new Set<string>();

  for (const doc of docs) {
    for (const el of Array.from(doc.querySelectorAll(selector))) {
      if (tagged.length >= maxElements * 2) break;
      const tag = el.tagName;
      const h = el as HTMLElement;
      if (tag === "INPUT" && (el as HTMLInputElement).type === "hidden") continue;
      // 상호작용 요소 안의 상호작용 요소(예: a 안의 span[onclick])는 바깥만 남긴다
      if (tag !== "INPUT" && tag !== "SELECT" && tag !== "TEXTAREA" && el.parentElement?.closest(selector)) continue;
      if (!isVisible(el) && !isStyledToggle(el)) continue;

      const item: AgentPageElement = { ref: "", kind: "button", name: "" };
      const aria = clean(el.getAttribute("aria-label") || el.getAttribute("title"));
      if (tag === "A") {
        const raw = (el.getAttribute("href") || "").trim();
        const isJs = !raw || raw.startsWith("#") || raw.toLowerCase().startsWith("javascript:");
        item.kind = "link";
        item.name = clean(h.innerText || el.textContent) || aria || clean((el.querySelector("img") as HTMLImageElement | null)?.alt);
        if (!isJs) {
          try {
            const abs = new URL(raw, doc.baseURI);
            const host = abs.hostname.toLowerCase();
            if (host !== "inu.ac.kr" && !host.endsWith(".inu.ac.kr")) continue; // 학교 밖 링크 제외
            if (seenHref.has(abs.href)) continue;
            seenHref.add(abs.href);
            item.href = abs.href;
          } catch {
            continue;
          }
        } else {
          item.js = true;
        }
      } else if (tag === "INPUT") {
        const input = el as HTMLInputElement;
        const type = (input.type || "text").toLowerCase();
        item.field = input.name || undefined;
        if (input.form) item.formMethod = (input.form.method || "get").toUpperCase();
        if (type === "password") {
          item.kind = "password";
          item.name = input.placeholder || labelFor(el) || "비밀번호";
        } else if (type === "checkbox" || type === "radio") {
          item.kind = type;
          item.checked = input.checked;
          item.name = labelFor(el) || aria || input.value || input.name;
        } else if (["submit", "button", "image", "reset"].includes(type)) {
          item.kind = "button";
          item.name = input.value || aria || input.alt || (type === "image" ? "검색" : type);
          item.submit = (type === "submit" || type === "image") && Boolean(input.form);
        } else if (["file", "color", "range"].includes(type)) {
          continue;
        } else {
          item.kind = "input";
          item.name = aria || input.placeholder || labelFor(el) || input.name;
          item.value = input.value;
        }
        item.disabled = input.disabled || undefined;
      } else if (tag === "SELECT") {
        const sel = el as HTMLSelectElement;
        item.kind = "select";
        item.name = aria || labelFor(el) || sel.name;
        item.field = sel.name || undefined;
        item.options = Array.from(sel.options).slice(0, 40).map((o) => ({ text: clean(o.text).slice(0, 40), value: o.value }));
        item.value = sel.value;
        item.disabled = sel.disabled || undefined;
      } else if (tag === "TEXTAREA") {
        const ta = el as HTMLTextAreaElement;
        item.kind = "textarea";
        item.name = aria || ta.placeholder || labelFor(el) || ta.name;
        item.value = ta.value;
        item.field = ta.name || undefined;
      } else {
        item.kind = "button";
        item.name = clean(h.innerText || el.textContent) || aria;
        if (tag === "BUTTON") {
          const btn = el as HTMLButtonElement;
          item.submit = (btn.type || "submit").toLowerCase() === "submit" && Boolean(btn.form);
          if (btn.form) item.formMethod = (btn.form.method || "get").toUpperCase();
          item.disabled = btn.disabled || undefined;
        }
      }
      item.name = redact(clean(item.name)).slice(0, 80);
      if (!item.name && item.kind !== "input" && item.kind !== "textarea") continue;
      if (inNav(el)) item.nav = true;
      tagged.push({ el, item });
      (item.nav ? navEls : mainEls).push(item);
    }
  }

  const ordered = [...mainEls, ...navEls].slice(0, maxElements);
  ordered.forEach((item, i) => {
    item.ref = `e${i + 1}`;
  });
  for (const { el, item } of tagged) {
    if (item.ref) el.setAttribute("data-inu-ref", item.ref);
  }

  // 본문: 메뉴 영역을 뺀 텍스트를 우선 쓴다
  const mainTextOf = (doc: Document): string => {
    const body = doc.body;
    if (!body) return "";
    const clone = body.cloneNode(true) as HTMLElement;
    for (const n of Array.from(clone.querySelectorAll("script,style,noscript,template,svg"))) n.remove();
    for (const n of Array.from(clone.querySelectorAll("*"))) {
      const attr = `${n.id || ""} ${typeof (n as HTMLElement).className === "string" ? (n as HTMLElement).className : ""}`;
      const role = n.getAttribute("role");
      if (
        NAV_TAGS.has(n.tagName) || role === "navigation" || role === "banner" || role === "contentinfo" ||
        (NAV_ATTR.test(attr) && !MAIN_ATTR.test(attr))
      ) {
        n.remove();
      }
    }
    // innerText는 화면에 붙은 원본 요소에서만 줄바꿈을 지키므로, 복제본은 textContent + 블록 경계로 만든다
    for (const n of Array.from(clone.querySelectorAll("br,p,div,li,tr,h1,h2,h3,h4,h5,h6,dt,dd,section,article,table"))) {
      n.insertAdjacentText("beforebegin", "\n");
    }
    for (const n of Array.from(clone.querySelectorAll("td,th"))) n.insertAdjacentText("beforebegin", " | ");
    return clone.textContent || "";
  };
  const fullTextOf = (doc: Document): string => (doc.body ? (doc.body as HTMLElement).innerText || doc.body.textContent || "" : "");
  const norm = (s: string) =>
    s
      .split(/\r?\n/)
      .map((line) => line.replace(/[ \t ]+/g, " ").replace(/^[ |]+|[ |]+$/g, "").trim())
      .filter(Boolean)
      .join("\n");
  let text = norm(docs.map(mainTextOf).join("\n"));
  if (text.length < 40) text = norm(docs.map(fullTextOf).join("\n"));
  text = redact(text);
  if (text.length > maxChars) text = text.slice(0, maxChars);

  const url = window.location.href;
  const lowerUrl = url.toLowerCase();
  const hasPassword = Boolean(document.querySelector('input[type="password"]'));
  const title = clean(document.title);
  const loginWall =
    lowerUrl.includes("login.face") ||
    lowerUrl.includes("/enpass/login") ||
    lowerUrl.includes("sso/login") ||
    (hasPassword && (title.includes("로그인") || text.slice(0, 1500).includes("로그인")) && text.length < 1500);

  let loginLink: string | undefined;
  for (const a of Array.from(document.querySelectorAll("a[href]"))) {
    const href = (a as HTMLAnchorElement).href || "";
    if (href.includes("login.face") && href.includes("redirectUrl")) {
      loginLink = href;
      break;
    }
  }

  return { url, title, text, elements: ordered, dialogs, loginWall, loginLink };
}

export interface AgentOpResult {
  ok: boolean;
  error?: string;
  errorCode?: string;
}

/**
 * 번호로 요소를 찾아 클릭/입력/선택한다. MAIN world에서 실행된다(페이지 스크립트의 이벤트 핸들러가 반응하도록).
 * approved=true면 이번 동작 중 뜨는 확인창(confirm)에 '확인'으로 답한다.
 */
export function performAgentOpInPage(
  op: string,
  ref: string,
  text: string | null,
  value: string | null,
  submit: boolean,
  approved: boolean,
): AgentOpResult {
  const find = (doc: Document, depth: number): Element | null => {
    const hit = doc.querySelector(`[data-inu-ref="${ref}"]`);
    if (hit) return hit;
    if (depth > 3) return null;
    for (const frame of Array.from(doc.querySelectorAll("iframe, frame"))) {
      try {
        const fdoc = (frame as HTMLIFrameElement).contentDocument;
        const found = fdoc ? find(fdoc, depth + 1) : null;
        if (found) return found;
      } catch {
        // 다른 출처
      }
    }
    return null;
  };
  const el = find(document, 0) as HTMLElement | null;
  if (!el) return { ok: false, errorCode: "STALE_REF", error: `요소 ${ref}를 찾지 못했습니다. 페이지가 바뀌었을 수 있습니다.` };

  try {
    (window.top as any).__inuConfirmAnswer = approved === true;
  } catch {
    (window as any).__inuConfirmAnswer = approved === true;
  }
  // 새 창으로 열리는 링크/스크립트는 같은 탭에서 열리게 바꾼다 (숨은 창 하나만 관리)
  try {
    const w = el.ownerDocument.defaultView as any;
    if (w && !w.__inuOpenPatched) {
      w.__inuOpenPatched = true;
      w.open = (u?: string | URL) => {
        if (u) w.location.href = String(u);
        return w;
      };
    }
  } catch {
    // 무시
  }

  const fire = (target: HTMLElement, type: string) => {
    const view = target.ownerDocument.defaultView || window;
    const Ctor = type.startsWith("key") ? (view as any).KeyboardEvent : type === "input" || type === "change" ? (view as any).Event : (view as any).MouseEvent;
    const init: any = { bubbles: true, cancelable: true };
    if (type.startsWith("key")) {
      init.key = "Enter";
      init.code = "Enter";
      init.keyCode = 13;
      init.which = 13;
    }
    target.dispatchEvent(new Ctor(type, init));
  };
  const setNativeValue = (target: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, v: string) => {
    const proto = Object.getPrototypeOf(target);
    const desc = Object.getOwnPropertyDescriptor(proto, "value");
    if (desc?.set) desc.set.call(target, v);
    else (target as any).value = v;
    fire(target as HTMLElement, "input");
    fire(target as HTMLElement, "change");
  };

  if (op === "click") {
    if ((el as any).disabled) return { ok: false, errorCode: "DISABLED", error: "비활성화된 요소라 누를 수 없습니다." };
    if (el.tagName === "A") (el as HTMLAnchorElement).target = "_self";
    if (el.tagName === "INPUT" && /password/i.test((el as HTMLInputElement).type)) {
      return { ok: false, errorCode: "BLOCKED", error: "비밀번호 칸은 조작하지 않습니다." };
    }
    el.scrollIntoView?.({ block: "center" });
    fire(el, "mousedown");
    fire(el, "mouseup");
    el.click();
    return { ok: true };
  }

  if (op === "type") {
    const input = el as HTMLInputElement | HTMLTextAreaElement;
    if (!("value" in input) || el.tagName === "SELECT") return { ok: false, errorCode: "NOT_INPUT", error: "글자를 입력할 수 있는 칸이 아닙니다." };
    if ((input as HTMLInputElement).type === "password") return { ok: false, errorCode: "BLOCKED", error: "비밀번호 칸에는 입력하지 않습니다." };
    input.focus();
    setNativeValue(input, text ?? "");
    if (submit) {
      fire(el, "keydown");
      fire(el, "keypress");
      fire(el, "keyup");
      const form = (input as HTMLInputElement).form;
      if (form) {
        if (typeof form.requestSubmit === "function") form.requestSubmit();
        else form.submit();
      }
    }
    return { ok: true };
  }

  if (op === "select") {
    const sel = el as HTMLSelectElement;
    if (el.tagName !== "SELECT") return { ok: false, errorCode: "NOT_SELECT", error: "선택 상자가 아닙니다." };
    const wanted = (value ?? "").trim();
    const opts = Array.from(sel.options);
    const match =
      opts.find((o) => o.value === wanted) ||
      opts.find((o) => o.text.trim() === wanted) ||
      opts.find((o) => wanted && o.text.includes(wanted));
    if (!match) {
      return { ok: false, errorCode: "NO_OPTION", error: `'${wanted}' 보기가 없습니다. 보기: ${opts.map((o) => o.text.trim()).join(", ")}` };
    }
    setNativeValue(sel, match.value);
    return { ok: true };
  }

  return { ok: false, errorCode: "UNSUPPORTED_OP", error: `지원하지 않는 동작: ${op}` };
}

/** 에이전트 창 표시: window.name에 표식을 남겨 dialogHook이 이 창에서만 알림창을 가로채게 한다. */
export function markAgentWindowInPage(): boolean {
  const MARK = "inu-agent-browser";
  try {
    if (!String(window.name || "").startsWith(MARK)) window.name = MARK;
    return true;
  } catch {
    return false;
  }
}
