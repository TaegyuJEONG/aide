// Aide's own small server has one fixed port (the box app and Command Center call it). When something else holds it,
// starting the server would end Aide with an error: wait here until it is free, and say so once.
import { createServer } from "node:net";

export const portFree = (port: number) => new Promise<boolean>((done) => {
  const s = createServer();
  s.once("error", () => done(false));
  s.listen(port, "127.0.0.1", () => s.close(() => done(true)));
});

export async function waitForPort(port: number, tell: (line: string) => void, everyMs = 5000): Promise<void> {
  for (let told = false; !(await portFree(port)); told = true) {
    if (!told) tell("Another copy of Aide is already running on this Mac. Quit that one, and this one will start by itself.");
    await new Promise((r) => setTimeout(r, everyMs));
  }
}
