// From an interactive SSH shell on the dedicated VM:
//   cd /home/oaa/only-as-asked && node scripts/preview.ts <reviewId>
// Compare the ID and full digest with the original approval request. Never
// paste a preview into a chat, log, or issue. This command cannot approve.
import { realpathSync } from "node:fs";
import { hostname, userInfo } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readPreview } from "../src/preview.ts";

try {
  const root = realpathSync(fileURLToPath(new URL("../", import.meta.url)));
  if (process.argv.length !== 3 || !process.stdout.isTTY || process.platform !== "linux" ||
      hostname().split(".")[0] !== "oaa-demo" || userInfo().username !== "oaa" ||
      root !== realpathSync("/home/oaa/only-as-asked")) throw Error();
  process.stdout.write(readPreview(join(root, ".local/previews"), process.argv[2]) + "\n");
} catch {
  process.stderr.write("Preview unavailable. Use the VM terminal and an unexpired review ID. Do not approve.\n");
  process.exitCode = 1;
}
