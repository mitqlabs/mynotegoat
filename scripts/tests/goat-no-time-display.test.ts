/**
 * No-time appointments (date only) read "No time" in G.O.A.T.'s schedule
 * lists, never blank, "12am" or "12: AM". Check-in questions leave the time out.
 * Run: npx tsx scripts/tests/goat-no-time-display.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const files = [
  "src/components/global-goat.tsx",
  "src/components/goat-briefing-board.tsx",
  "src/lib/goat-closeout.ts",
  "src/lib/goat-dialog.ts",
  "src/lib/goat-page-model.ts",
  "src/lib/goat-quick.ts",
  "src/lib/goat-appt-stats.ts",
  "src/lib/goat-briefs.ts",
  "src/lib/goat-office.ts",
  "src/lib/goat-practice.ts",
  "src/lib/goat-schedule-query.ts",
];
for (const f of files) {
  const src = readFileSync(f, "utf8");
  assert.match(src, /"No time"|\(no time\)/, `${f} handles no-time visits`);
}
const quick = readFileSync("src/lib/goat-quick.ts", "utf8");
assert.doesNotMatch(quick, /\(\$\{to12hLabel\(appt\.startTime\)\} \$\{what\}\)/, "check-in/out question drops a blank time");
const handbook = readFileSync("src/lib/handbook-goat.ts", "utf8");
assert.match(handbook, /shows \\"No time\\" in G\.O\.A\.T\.'s schedule lists/);
console.log("goat-no-time-display ok");
