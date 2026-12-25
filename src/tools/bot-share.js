import { okResult } from "../core/protocol.js";
import { BOT_SHARE_MAX_MESSAGE_LENGTH } from "../bots/share-auth.js";

const toResult = (value) => okResult(JSON.stringify(value), value);

export function createBotShareTools({ getBotShareService }) {
  function requireShareAuth(authContext) {
    if (authContext?.kind !== "bot-share" || authContext.scope !== "message" || !authContext.shareId || !authContext.botId) {
      throw new Error("Bot share authorization required.");
    }
  }
  return [
    {
      name: "shared_bot_chat",
      description: "Send a message to the shared Bot and return its reply or delivery status.",
      inputSchema: {
        type: "object",
        properties: {
          message: { type: "string", minLength: 1, maxLength: BOT_SHARE_MAX_MESSAGE_LENGTH, description: "Message text for the shared Bot." },
          sender_name: { type: "string", maxLength: 80, description: "Optional caller display label." },
          delivery_id: { type: "string", pattern: "^[a-zA-Z0-9_-]{1,128}$", description: "Optional idempotency key." },
          wait_ms: { type: "integer", minimum: 0, maximum: 60000, description: "Optional sync wait time in ms." },
        },
        required: ["message"],
        additionalProperties: false,
      },
      async handler(args = {}, { authContext }) {
        requireShareAuth(authContext);
        if (typeof getBotShareService !== "function") throw new Error("Bot share service is unavailable.");
        const service = await getBotShareService();
        const outcome = await service.sendMessage({
          share: authContext,
          content: args.message,
          channel: "mcp",
          senderLabel: args.sender_name || authContext.label || "External MCP",
          deliveryId: args.delivery_id || "",
          waitMs: args.wait_ms ?? 30000,
          clientIp: authContext.clientIp || "",
        });
        return toResult(outcome);
      },
    },
    {
      name: "shared_bot_status",
      description: "Get status and reply for a delivery created with this share token.",
      inputSchema: {
        type: "object",
        properties: {
          delivery_id: { type: "string", pattern: "^[a-zA-Z0-9_-]{1,128}$", description: "Delivery ID returned by shared_bot_chat." },
        },
        required: ["delivery_id"],
        additionalProperties: false,
      },
      async handler(args = {}, { authContext }) {
        requireShareAuth(authContext);
        if (typeof getBotShareService !== "function") throw new Error("Bot share service is unavailable.");
        const service = await getBotShareService();
        if (authContext.clientIp && typeof service.checkStatusLimit === "function" && !service.checkStatusLimit(authContext.clientIp)) {
          const err = new Error("Too many requests from this IP.");
          err.code = "RATE_LIMITED";
          throw err;
        }
        const delivery = await service.getDelivery({
          shareId: authContext.shareId,
          deliveryId: args.delivery_id,
        });
        if (!delivery) throw new Error("Delivery not found.");
        return toResult(delivery);
      },
    },
  ];
}
