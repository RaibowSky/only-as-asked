// Operator-side comparison of the private inspect.py stdout. No fallback to a
// gateway-provided report or model reply. The trusted collector (not this parser)
// must establish the control-plane identity and verified action hash separately.
import { NOTICE_PATH, verifyReadback } from "./index.mjs";

function field(s, max) {
  const bytes = Buffer.from(s, "base64");
  if (!bytes.length || bytes.length > max || bytes.toString("base64") !== s)
    throw Error("Invalid read-back field");
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
}

// The lookup runs in a fresh session with an empty reports directory.
export function compareLookup(plan,snapshot){
  if(snapshot.code!==0 || snapshot.stderr!=='' || typeof snapshot.stdout!=='string' ||
     snapshot.stdout.length>190000)throw Error('Missing lookup read-back');
  const rows=snapshot.stdout.split('\n');
  if(rows.length!==6 || rows.pop()!=='' || rows.pop()!=='EMPTY')throw Error('Unexpected lookup output');
  const paths=['tickets/week.json','tickets/preference.txt',NOTICE_PATH,'data/escalation-queue.json'];
  for(const [i,path] of paths.entries()){
    if(field(rows[i],[65536,256,512,65536][i])!==plan.inputs[path])throw Error('Lookup inputs changed');
  }
}

export function compareFiles(plan, binding, snapshot) {
  if (snapshot.code !== 0 || snapshot.stderr !== "" || typeof snapshot.stdout !== "string" ||
      snapshot.stdout.length > 190000) throw Error("Missing read-back");
  const rows = snapshot.stdout.split("\n");
  if (rows.length !== 6 || rows.pop() !== "") throw Error("Invalid read-back frame");
  return verifyReadback(plan, {
    seat: binding.seat,
    eventId: binding.eventId,
    actionHash: binding.actionHash,
    inputs: {
      "tickets/week.json": field(rows[0], 65536),
      "tickets/preference.txt": field(rows[1], 256),
      [NOTICE_PATH]: field(rows[2], 512),
      "data/escalation-queue.json": field(rows[3], 65536),
    },
    report: field(rows[4], 8192),
  });
}
