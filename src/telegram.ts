import type { Admission } from "./admission.ts";
import { opaqueId, safeText } from "./intent/policy.ts";

type Command = {
  channel: string;
  channelId?: string;
  accountId?: string;
  senderId?: string;
  isAuthorizedSender: boolean;
  from?: string;
  to?: string;
  agentId?: string;
  sessionKey?: string;
  messageThreadId?: string | number;
  commandBody: string;
  args?: string;
};

// OpenClaw 2026.12.16 bot-native-command-plugins.ts uses the numeric sender,
// telegram:<chatId> for both ends of a regular DM, and the target session.
// A channel's direct-message topic is a different destination.
export function telegramCommand(ctx: Command, cfg: Record<string, unknown>) {
  const { senderId, accountId, channel, agentId, sessionKey, args } = ctx;
  if (ctx.isAuthorizedSender !== true || cfg.localTasks !== false ||
      channel !== "telegram" || cfg.channel !== channel ||
      (ctx.channelId !== undefined && ctx.channelId !== channel) ||
      !opaqueId(agentId) || agentId !== cfg.agentId ||
      !opaqueId(accountId) || accountId !== cfg.accountId ||
      !opaqueId(senderId) || senderId !== cfg.senderId ||
      !/^[1-9][0-9]{3,17}$/.test(senderId) || !Number.isSafeInteger(Number(senderId)) ||
      ctx.from !== "telegram:" + senderId || ctx.to !== ctx.from ||
      !opaqueId(sessionKey)) return;

  // The SDK defaults to a shared main DM. It can also isolate the peer or
  // account. A topic must match its own session, including the chat owner.
  const base = "agent:" + agentId + ":";
  const roots = [base + "main", base + "direct:" + senderId, base + "telegram:direct:" + senderId,
    base + "telegram:" + accountId + ":direct:" + senderId];
  const thread = ctx.messageThreadId;
  let suffix = "";
  if (thread !== undefined) {
    if ((typeof thread !== "number" && typeof thread !== "string") ||
        !/^[1-9][0-9]*$/.test(String(thread)) || !Number.isSafeInteger(Number(thread))) return;
    suffix = ":thread:" + senderId + ":" + thread;
  }
  if (!roots.some(key => key + suffix === sessionKey)) return;

  // plugin-command-execution.ts sanitizes and truncates args before the
  // handler. Only the same complete argument string may create or revoke.
  const input = args ?? "";
  if (typeof input !== "string" || input !== input.trim() ||
      ctx.commandBody !== (input ? "/guard " + input : "/guard") ||
      (input && !safeText(input, 4096))) return;
  return { senderId, accountId, channel, sessionKey, input };
}

type Identity = { senderId?: string; accountId?: string; channelId?: string };
type AgentIdentity = Identity & {
  channel?: string;
  messageProvider?: string;
  chatId?: string;
  channelContext?: { sender?: { id?: string }; chat?: { id?: string } };
};

function agrees(value: string, ...claims: (string | undefined)[]) {
  return claims.some(v => v === value) && claims.every(v => v === undefined || v === value);
}

// Agent hooks use channel/messageProvider for the service. Unlike the command
// context, channelId can be the numeric chat ID. Do not let a matching field
// shadow a conflicting sender, provider, account, or destination.
export function telegramClaimMatches(
  p: Pick<Admission, "channel" | "senderId" | "accountId">,
  ctx: AgentIdentity,
  event: Identity,
) {
  return p.channel === "telegram" &&
    agrees(p.channel, ctx.channel, ctx.messageProvider) &&
    agrees(p.senderId, ctx.senderId, event.senderId) &&
    (ctx.channelContext?.sender?.id === undefined || ctx.channelContext.sender.id === p.senderId) &&
    agrees(p.accountId, ctx.accountId, event.accountId) &&
    [ctx.channelId, event.channelId].every(id =>
      id === undefined || id === p.channel || id === p.senderId || id === "telegram:" + p.senderId) &&
    [ctx.chatId, ctx.channelContext?.chat?.id].every(id =>
      id === undefined || id === p.senderId || id === "telegram:" + p.senderId);
}
