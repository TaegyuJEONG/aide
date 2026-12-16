// 상자에 보이는 도구 아이콘: 이름 → 그림 주소. 상자(Aide)가 둥근 사각 타일(앱 아이콘처럼)로 그린다.
//   http(s) 주소 = 그 서비스의 아이콘, 파일 경로 = 로컬 로고, "sf:이름" = macOS 기본 아이콘(SF Symbols)
//   주소 뒤 #bg=타일색&pad=여백&zoom=확대: 로고 모양에 맞춰 타일을 꽉 채우거나 여백을 둔다

export const ICONS: Record<string, string> = {
  gmail: "https://ssl.gstatic.com/ui/v1/icons/mail/rfr/gmail.ico#bg=ffffff&pad=3", // 투명 바탕 M → 흰 타일에 여백
  github: "https://github.com/fluidicon.png#bg=24292f&pad=0&zoom=1.5", // 둥근 마크 → 같은 색 타일, 바깥 테두리는 잘라 냄
  vercel: "https://assets.vercel.com/image/upload/front/favicon/vercel/180x180.png#bg=000000&pad=0", // 검은 사각 + 흰 삼각형 → 꽉 채움
  youtube: "https://www.youtube.com/favicon.ico#bg=ffffff&pad=2.5",
  cc: "sf:square.grid.2x2.fill", // 커맨드 센터
  memory: "sf:brain", // 기억 서랍
  ai: "sf:sparkles", // 에이드가 생각하고 쓰는 중 (답장, 할 일 초안)
  build: "sf:hammer.fill",
  web: "sf:globe",
  // 스킬 녹화 (recorder.ts): 기록 중 표시와 기록된 단계
  rec: "sf:record.circle#bg=e5483f",
  click: "sf:cursorarrow.click",
  type: "sf:character.cursor.ibeam",
  voice: "sf:waveform",
};

/** 페이지 단계: 그 사이트의 아이콘 (서비스 아이콘과 같은 흰 타일). 사이트 자신에서만 받아 온다. */
export const siteIcon = (url: string) => {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? `${u.origin}/favicon.ico#bg=ffffff&pad=2.5` : ICONS.web;
  } catch {
    return ICONS.web;
  }
};

export const icon = (name: string) => ICONS[name] ?? name;
