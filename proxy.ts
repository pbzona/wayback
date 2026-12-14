import { NextResponse, type NextRequest } from "next/server";
import { env } from "@/lib/config";
import { route } from "@/lib/router";
import { getLedger, getRegistry } from "@/lib/store";

/**
 * Runs on every request. Requests for a dated hostname
 * (`<when>--<project>.<shared domain>`, or `<when>.wayback.<project domain>`)
 * are sent to the deployment that was live then. Everything else falls through
 * to the Wayback UI.
 *
 * There is no `matcher` on purpose: on a Wayback hostname every path, including
 * `/_next/static`, belongs to the tracked site and has to be routed.
 */
export async function proxy(request: NextRequest) {
  const result = await route(
    { method: request.method, url: request.url, headers: request.headers },
    {
      getRegistry: () => getRegistry(),
      getLedger: (projectId) => getLedger(projectId),
      fetch,
      now: () => Date.now(),
      uiOrigin: env.uiOrigin(),
    },
  );

  if (result.kind === "pass") return NextResponse.next();
  if (result.kind === "response") return result.response;

  const response = NextResponse.rewrite(result.url, {
    request: { headers: result.requestHeaders },
  });
  for (const [name, value] of Object.entries(result.responseHeaders)) {
    response.headers.set(name, value);
  }
  return response;
}
