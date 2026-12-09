import { json, error } from "@sveltejs/kit";
import { env } from "$env/dynamic/private";
import { mintDemoToken } from "$lib/server/tokens";
import type { RequestHandler } from "./$types";

export const POST: RequestHandler = async ({ request, cookies, url }) => {
  // This is a local demo. Add your app's authentication and rate limiting before hosting it.
  if (request.headers.get("origin") !== url.origin) error(403, "Invalid origin");
  if (!env.TRIGGER_SECRET_KEY) error(503, "Set TRIGGER_SECRET_KEY on the demo server");
  const body = await request.json().catch(() => null);
  if (
    !body ||
    (body.kind !== "read" && body.kind !== "trigger") ||
    (body.kind === "trigger" && !["browser-progress", "browser-llm"].includes(body.taskId))
  )
    error(400, "Unsupported token request");
  let session = cookies.get("realtime-demo");
  if (!session || !/^[a-f0-9-]{36}$/.test(session)) {
    session = crypto.randomUUID();
    cookies.set("realtime-demo", session, {
      path: "/",
      httpOnly: true,
      sameSite: "strict",
      secure: url.protocol === "https:",
      maxAge: 60 * 60,
    });
  }
  try {
    return json(await mintDemoToken({ tag: `demo:${session}` }, body, env.TRIGGER_SECRET_KEY), {
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    error(502, "Unable to mint demo token. Check server credentials.");
  }
};
