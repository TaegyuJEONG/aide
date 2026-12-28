// Tool icons shown in the box: name → image address. The box (Aide) draws them as rounded-square tiles (like app icons).
//   http(s) address = that service's icon, file path = local logo, "sf:name" = built-in macOS icon (SF Symbols)
//   #bg=tile color&pad=padding&zoom=enlargement after the address: fill the tile or leave padding to suit the logo's shape

export const ICONS: Record<string, string> = {
  gmail: "https://ssl.gstatic.com/ui/v1/icons/mail/rfr/gmail.ico#bg=ffffff&pad=3", // M on transparent background → padding on a white tile
  github: "https://github.com/fluidicon.png#bg=24292f&pad=0&zoom=1.5", // Round mark → tile of the same color, outer border cropped off
  vercel: "https://assets.vercel.com/image/upload/front/favicon/vercel/180x180.png#bg=000000&pad=0", // Black square + white triangle → fill completely
  youtube: "https://www.youtube.com/favicon.ico#bg=ffffff&pad=2.5",
  cc: "sf:square.grid.2x2.fill", // Command center
  memory: "sf:brain", // Memory drawer
  ai: "sf:sparkles", // Aide is thinking and writing (replies, task drafts)
  build: "sf:hammer.fill",
  web: "sf:globe",
  // Skill recording (recorder.ts): recording-in-progress indicator and recorded steps
  rec: "sf:record.circle#bg=e5483f",
  click: "sf:cursorarrow.click",
  type: "sf:character.cursor.ibeam",
  voice: "sf:waveform",
};

/** Page step: that site's icon (same white tile as the service icons). Fetched only from the site itself. */
export const siteIcon = (url: string) => {
  try {
    const u = new URL(url);
    return /^https?:$/.test(u.protocol) ? `${u.origin}/favicon.ico#bg=ffffff&pad=2.5` : ICONS.web;
  } catch {
    return ICONS.web;
  }
};

export const icon = (name: string) => ICONS[name] ?? name;
