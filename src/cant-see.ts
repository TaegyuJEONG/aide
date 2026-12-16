// What is said when macOS has not let Aide see the screen. Nothing asks for the permission here or in the helper app: it is
// asked only by the welcome page's "Show me the switch", or when the user says so (cc/main.ts mac_script). 16-first-run.md.
import { isEn } from "./lang.mjs";

export const NO_AX = () => isEn()
  ? "Aide can't see the screen yet: Accessibility is off for Aide. Turn it on with \"Show me the switch\" on the welcome page, or in System Settings under Accessibility."
  : "아직 화면을 볼 수 없어요: Aide의 손쉬운 사용 권한이 꺼져 있어요. 환영 화면의 \"Show me the switch\"나 시스템 설정 > 손쉬운 사용에서 켜 주세요.";

export const NO_SCREEN = () => isEn()
  ? "Aide can't see the screen yet: Screen Recording is off for Aide. Turn it on with \"Show me the switch\" on the welcome page, or in System Settings under Screen Recording."
  : "아직 화면을 볼 수 없어요: Aide의 화면 기록 권한이 꺼져 있어요. 환영 화면의 \"Show me the switch\"나 시스템 설정 > 화면 및 시스템 오디오 녹음에서 켜 주세요.";
