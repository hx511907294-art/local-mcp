export const BOT_LIFECYCLE_TOOLS = Object.freeze(["bot_inbox_claim", "bot_reply", "bot_heartbeat"]);
export const BOT_READ_TOOLS = Object.freeze(["list_directory", "read_file", "search_files"]);
export const BOT_COLLAB_TOOLS = Object.freeze(["agent_list", "agent_dispatch", "agent_notify", "agent_result"]);
export const BOT_FULL_ACCESS_SCOPE = "full_access";
export const BOT_FORBIDDEN_FULL_ACCESS_TOOLS = Object.freeze(["bot_create"]);
export const BOT_ALLOWED_SCOPES = Object.freeze([
  ...BOT_LIFECYCLE_TOOLS,
  ...BOT_READ_TOOLS,
  ...BOT_COLLAB_TOOLS,
  BOT_FULL_ACCESS_SCOPE,
]);
