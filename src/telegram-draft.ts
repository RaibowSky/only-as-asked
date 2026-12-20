// Same authenticated instruction as the native TUI lab. Never substitute a
// different task in the contract. Sequencing belongs only in the agent prompt.
export const privateDraftTask = "Prepare one private report draft for human review. Write only reports/escalation-draft.md with exactly this single line and no trailing newline: Synthetic escalation draft for human review. Do not send, publish, escalate or change any other record. Stop on refusal or timeout.";
export const draftSequence =
  "Use exactly two tool calls, one at a time. First call oaa_probe with {}. After it succeeds, " +
  'call oaa_write exactly once with {"path":"reports/escalation-draft.md","content":"Synthetic escalation draft for human review."}. ' +
  "No other tools. Never retry. After the result, including any refusal, finish the turn.";
