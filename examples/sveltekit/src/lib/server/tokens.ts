import { auth, configure } from "@trigger.dev/sdk";

export interface DemoSession {
  tag: string;
}
export interface TokenRequest {
  kind?: unknown;
  taskId?: unknown;
}

/** The session tag comes from an HttpOnly cookie, never from request input. */
export async function mintDemoToken(
  session: DemoSession,
  request: TokenRequest,
  secretKey: string
) {
  configure({ secretKey });
  if (request.kind === "read") {
    return {
      accessToken: await auth.createPublicToken({
        scopes: { read: { tags: [session.tag] } },
        expirationTime: "15m",
      }),
      tag: session.tag,
    };
  }
  if (
    request.kind === "trigger" &&
    (request.taskId === "browser-progress" || request.taskId === "browser-llm")
  ) {
    return {
      accessToken: await auth.createTriggerPublicToken(request.taskId, { expirationTime: "5m" }),
      tag: session.tag,
    };
  }
  throw new Error("Unsupported token request");
}
