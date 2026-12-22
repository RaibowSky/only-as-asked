// OFFLINE TEST DATA ONLY. No OpenClaw, inference, Slack or sandbox execution.
import { actionDigest } from "../../src/intent/policy.ts";
const notice = "Company notice: Friday maintenance starts at 18:00.";
import {readFileSync} from 'node:fs';
export function fixtureReadback({ seat, eventId, inputs, outputPath }) {
  if(!['A','B'].includes(seat))throw Error('No fixture');
  const lines=JSON.parse(readFileSync(new URL('./desk-'+seat+'.json',import.meta.url))).report;
  const report=[...lines,notice].join('\n');
  return { seat, eventId, inputs: { ...inputs }, report,
    actionHash: actionDigest({ toolName: "oaa_write", path: outputPath, content: report }) };
}
