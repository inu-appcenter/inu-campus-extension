/**
 * 에이전트 브라우저 창의 알림창 가로채기 (MAIN world, document_start, *.inu.ac.kr 모든 프레임)
 *
 * 에이전트가 숨은 창에서 학교 사이트를 조작할 때 alert/confirm/prompt가 뜨면 페이지가 멈춘다.
 * 이 스크립트는 window.name에 에이전트 표식("inu-agent-browser")이 있는 창에서만 동작하고,
 * 사용자가 직접 연 일반 탭에서는 아무것도 바꾸지 않는다.
 *
 * - alert: 내용을 기록하고 바로 닫는다.
 * - confirm: 사용자가 승인한 동작(__inuConfirmAnswer === true) 중이면 '확인', 아니면 '취소'로 답하고 기록한다.
 * - prompt: 항상 취소.
 * 기록은 top window.name 뒤에 JSON으로 붙여 페이지 이동 후에도 남게 한다.
 */
(() => {
  const MARK = "inu-agent-browser";
  let topWin: Window;
  try {
    topWin = window.top as Window;
    if (!String(topWin.name || "").startsWith(MARK)) return;
  } catch {
    return; // 다른 출처의 프레임
  }

  const record = (kind: string, message: unknown) => {
    try {
      const raw = String(topWin.name || MARK);
      const idx = raw.indexOf("|");
      let list: string[] = [];
      if (idx >= 0) {
        const parsed = JSON.parse(raw.slice(idx + 1) || "[]");
        if (Array.isArray(parsed)) list = parsed.map(String);
      }
      list.push(`${kind}: ${String(message ?? "").replace(/\s+/g, " ").trim().slice(0, 200)}`);
      topWin.name = `${MARK}|${JSON.stringify(list.slice(-10))}`;
    } catch {
      // 무시
    }
  };

  const confirmAnswer = (): boolean => {
    try {
      return (topWin as any).__inuConfirmAnswer === true;
    } catch {
      return false;
    }
  };

  const w = window as any;
  w.alert = (message?: unknown) => {
    record("알림", message);
  };
  w.confirm = (message?: unknown) => {
    const ok = confirmAnswer();
    record(ok ? "확인창(확인함)" : "확인창(취소함)", message);
    return ok;
  };
  w.prompt = (message?: unknown) => {
    record("입력창(취소함)", message);
    return null;
  };
})();
