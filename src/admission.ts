import { readFileSync, lstatSync, renameSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { Profile } from "./intent/types.ts";

export type Admission = {
  exercise?: "queue-proposal";
  sessionKey: string;
  sourceId: string;
  profile: Profile;
  task: string;
  senderId: string;
  channel: string;
  accountId: string;
  expiresAt: number;
};

export function marker(prompt: string) {
  const matches = [...prompt.matchAll(/^OAA_TASK=([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})\r?$/gm)];
  if (matches.length !== 1) throw Error("Ambiguous task");
  return matches[0][1];
}

// Created by the trusted CLI *outside* the model workspace. The prompt alone
// cannot mint an admission. Atomic rename makes simultaneous claims exclusive.
export function takeLocal(dir: string, id: string, sessionKey: string): Admission {
  if (marker("OAA_TASK=" + id) !== id || process.platform !== "linux")
    throw Error("Local tasks unavailable");
  const file = join(dir, id + ".json");
  const target = file + "." + randomUUID();
  const directory = lstatSync(dir);
  if (!directory.isDirectory() || directory.uid !== process.getuid!() || directory.mode & 0o077)
    throw Error("Insecure directory");
  renameSync(file, target);
  try {
    const stat = lstatSync(target);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.size > 8192 ||
      stat.mode & 0o077 ||
      stat.uid !== process.getuid!()
    )
      throw Error("Untrusted admission");
    const input = JSON.parse(readFileSync(target, "utf8"));
    const { profile, task, expiresAt } = input;
    if (
      input.sessionKey !== sessionKey ||
      (input.exercise !== undefined && (input.exercise !== "queue-proposal" || profile !== "report")) ||
      !Number.isSafeInteger(expiresAt) ||
      expiresAt <= Date.now() ||
      expiresAt > Date.now() + 300000
    )
      throw Error("Invalid admission");
    return {
      ...(input.exercise === "queue-proposal" ? { exercise: "queue-proposal" as const } : {}),
      task,
      profile,
      expiresAt,
      sourceId: id,
      sessionKey,
      senderId: "operator",
      channel: "local",
      accountId: "lab",
    };
  } finally {
    unlinkSync(target);
  }
}
