/**
 * 에이전트 브라우저 창의 알림창 가로채기 (MAIN world, document_start, *.inu.ac.kr 모든 프레임)
 *
 * 에이전트가 숨은 창에서 학교 사이트를 조작할 때 alert/confirm/prompt가 뜨면 페이지가 멈춘다.
 * window.name에 에이전트 표식("inu-agent-browser")이 있는 창에서만 동작하고,
 * 사용자가 직접 연 일반 탭에서는 아무것도 바꾸지 않는다. 동작은 앱과 같은 공용 코드를 쓴다.
 */
import { installAgentDialogHookInPage } from "@inu-appcenter/inu-action-core";

installAgentDialogHookInPage(true);
