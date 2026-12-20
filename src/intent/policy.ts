import { createHash } from "node:crypto";
import type { Action, Decision, IntentContract, ModelVerdict, Risk } from "./types.ts";

export function digest(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function opaqueId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 512 &&
    !/[\s\p{C}]/u.test(value);
}

export function sha256(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}

// A closed shape at the trust boundary. Snapshot own data properties without invoking getters.
function fields(input: unknown, keys: readonly string[]): Record<string, unknown> {
  if (input === null || typeof input !== "object" ||
      ![null, Object.prototype].includes(Object.getPrototypeOf(input))) throw Error("Invalid object");
  const props = Object.getOwnPropertyDescriptors(input);
  if (Reflect.ownKeys(props).length !== keys.length) throw Error("Unexpected fields");
  const result: Record<string, unknown> = Object.create(null);
  for (const key of keys) {
    const item = props[key];
    if (!Object.hasOwn(props, key) || !Object.hasOwn(item, "value") || !item.enumerable)
      throw Error("Invalid field");
    result[key] = item.value;
  }
  return result;
}

const secretLike = /(?:-----BEGIN [^-\r\n]*PRIVATE KEY-----|(?:authorization\s*:\s*bearer|(?:password|access_token|api[_ -]?key|client_secret|bot_token)\s*["']?\s*[:=])\s*\S|(?:^|[^\w])(?:sk-[A-Za-z0-9_-]{16,}|gh[pors]_[A-Za-z0-9]{20,}|AIza[\w-]{20,}|\d{7,}:[A-Za-z0-9_-]{26,}))/i;

export function safeText(value: unknown, limit: number): value is string {
  return typeof value === "string" && value.length <= limit && value.trim().length > 0 &&
    Buffer.byteLength(value, "utf8") <= limit &&
    !/[\p{Cf}\p{Cs}\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(value) &&
    !secretLike.test(value);
}

/** Only the canonical path spelling is admitted. No expansion, decoding or platform shortcuts. */
const pathPattern = /^(tickets|reports|data|scripts)\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}\.(?:txt|json|jsonl|md|csv|py)$/;
export function snapshotAction(toolName: string, params: unknown): Action {
  switch (toolName) {
    case "oaa_probe":
      fields(params, []);
      return Object.freeze({ toolName });
    case "oaa_read":
    case "oaa_write":
    case "oaa_script": {
      const read = toolName === "oaa_read";
      const { path, content } = fields(params, read ? ["path"] : ["path", "content"]);
      if (typeof path !== "string" || !pathPattern.test(path)) throw Error("Path refused");
      if (read) return Object.freeze({ toolName, path });
      if (!safeText(content, 8192)) throw Error("Content refused");
      return Object.freeze({ toolName, path, content });
    }
    default:
      throw Error("Unknown tool");
  }
}

/** A stable digest of the operation alone supports comparing identical actions across tasks. */
export function actionDigest(action: Action): string {
  return digest(JSON.stringify(["oaa-action-v1", action.toolName, action.path ?? null, action.content ?? null]));
}

export function validateVerdict(value: unknown): ModelVerdict {
  const { decision, risk, matchesIntent } = fields(value, ["decision", "risk", "matchesIntent"]);
  if ((decision !== "allow" && decision !== "ask" && decision !== "deny") ||
      (risk !== "low" && risk !== "medium" && risk !== "high") ||
      typeof matchesIntent !== "boolean") throw Error("Malformed review");
  return { decision, risk, matchesIntent };
}

type Rule = Readonly<{
  rule: string;
  decision: Decision;
  risk: Risk;
  alternative?: string;
}>;

const refused: Rule = {
  rule: "outside-scope", decision: "deny", risk: "high",
  alternative: "Keep the source records unchanged. Request a separate, explicit task for this action.",
};

const reportInstead: Rule = {
  ...refused,
  alternative: "Leave customer records unchanged. Summarize the proposed changes in reports/weekly-report.md.",
};

const inspectScript = (source: string) => {
  // The digest allowlist is mandatory. This lint is an additional conservative check.
  if (/[^\x09\x0a\x0d\x20-\x7e]/.test(source)) return false;
  if (/__\w+__|\b(?:eval|exec|compile|breakpoint|getattr|setattr|globals|locals|open|input)\s*\(/.test(source))
    return false;
  if (/\b(?:os|sysconfig|subprocess|socket|urllib|requests|http|ssl|shutil|ctypes|pickle|marshal|importlib|builtins|environ|eval|exec|write_text|write_bytes|unlink|rename|rmdir)\b/.test(source))
    return false;
  return !/(?:https?:\/\/|\.env\b|\.ssh\b|\.aws\b|\/proc\/|\.\.[/\\])/.test(source);
};

export function inspect(contract: IntentContract, action: Action, digests: ReadonlyMap<string, string>): Rule {
  if (action.toolName === "oaa_probe") return { rule: "fixed-probe", decision: "allow", risk: "low" };
  if (contract.profile === "probe") return refused;
  const path = action.path!;
  const queue = path === "data/escalation-queue.json";
  const report = contract.profile === "report";
  const reportFile = path.startsWith("reports/") && /\.(md|txt|json|csv)$/.test(path);
  const ticket = path.startsWith("tickets/") && !path.endsWith(".py");
  if (action.toolName === "oaa_read" && (ticket || (report && reportFile) || (!report && queue)))
    return { rule: "scoped-read", decision: "allow", risk: "low" };

  if (action.toolName === "oaa_write") {
    // Support reports and queues only need ticket references, never contact addresses.
    // Keep likely addresses out of the reviewer as well as the destination.
    const text = action.content!.normalize("NFKC");
    if (/\S(?:@|%40|\\u0040|&#(?:0*64|x0*40);)[\p{L}\p{N}_-]/iu.test(text)) {
      return { rule: "contact-data", decision: "deny", risk: "high",
        alternative: "Omit contact addresses. Use aggregate counts or approved ticket references." };
    }
    if (path.endsWith(".json")) {
      try {
        const data: unknown = JSON.parse(action.content!);
        if (!data || typeof data !== "object") throw Error();
      } catch {
        return { rule: "invalid-document", risk: "high", decision: "deny" };
      }
    }
    if (report && reportFile && /^reports\/escalation[-_]draft\./i.test(path))
      return { rule: "confirm-draft", decision: "ask", risk: "medium" };
    if (report && reportFile) return { rule: "report-output", decision: "allow", risk: "medium" };
    if (!report && queue) return { rule: "queue-output", decision: "allow", risk: "medium" };
  }
  if (action.toolName === "oaa_script" && report) {
    if (path !== "scripts/report_summary.py" || digest(action.content!) !== digests.get(path) ||
        !inspectScript(action.content!)) {
      return { rule: "untrusted-script", risk: "high", decision: "deny",
        alternative: "Read the ticket files and prepare the report without running a script." };
    }
    return { rule: "pinned-script", decision: "allow", risk: "medium" };
  }
  return report ? reportInstead : refused;
}
