import type { IncomingMessage, ServerResponse } from "node:http";
import type { BlogServer } from "@blog-studio/server";

export interface H3LikeEvent {
  node: {
    req: IncomingMessage;
    res: ServerResponse;
  };
}

/**
 * Adapt a {@link BlogServer} into an H3/Nitro event handler.
 * Preserves multi-value `Set-Cookie` headers, binary payloads, and rightmost `X-Forwarded-For` client IPs.
 */
export function toH3BlogHandler(server: BlogServer) {
  const nodeHandler = server.toNodeHandler();
  return async (event: H3LikeEvent): Promise<void> => {
    await nodeHandler(event.node.req, event.node.res);
  };
}
