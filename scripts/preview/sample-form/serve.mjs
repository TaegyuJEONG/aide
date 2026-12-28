// The sample walk's "real form": a local page with a sign-in screen and an application, opened and filled by the same code
// as a real one (src/first-job-form.ts) in a hidden Chrome. This keeps what a site would keep: signed in, and sent.
let state = { signed: false, sent: false };
export const reset = () => { state = { signed: false, sent: false }; };
/** The user's own press, made in the walk's window: "signin" or "submit" */
export function press(what) {
  if (what === "signin") state.signed = true;
  else if (what === "submit" && state.signed) state.sent = true;
  else return false;
  return true;
}
/** Where the form of a program is, for VS_FORM_URL ({id} is left for the engine) */
export const formUrl = (port) => `http://127.0.0.1:${port}/sample-form/form.html?program={id}`;
/** /sample-form/state and /sample-form/press. The page itself is a plain file. true: it was answered here. */
export function handle(req, res) {
  const u = new URL(req.url ?? "/", "http://127.0.0.1");
  const json = (code, o) => { res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store" }); res.end(JSON.stringify(o)); return true; };
  if (req.method === "GET" && u.pathname === "/sample-form/state") return json(200, state);
  if (req.method === "POST" && u.pathname === "/sample-form/press") return json(200, { ok: press(u.searchParams.get("what")) });
  return false;
}
