import assert from "node:assert/strict";
import { formatSpecialistSummary, parseRecommendationGroups } from "../../src/lib/report-generator";

const sample = [
  "Lumbar",
  "- L5/S1 lumbar interlaminar epidural injection with leukocyte poor platelet rich plasma.",
  "",
  "Shoulder",
  "- Right shoulder intra-articular injection.",
  "",
  "Alternatives",
  "- Alternative to Injection Therapy: 4 sessions lumbar Biowave.",
  "",
  "Follow up",
  "- In 4 weeks.",
].join("\n");

const strict = (t: string) => parseRecommendationGroups(t, { strictHeadings: true });

// Read view: G.O.A.T. text → each heading bold, dashes removed from items.
{
  const g = strict(sample);
  assert.deepEqual(g.map((x) => x.heading), ["Lumbar", "Shoulder", "Alternatives", "Follow up"]);
  assert.equal(g[0].items[0], "L5/S1 lumbar interlaminar epidural injection with leukocyte poor platelet rich plasma.");
  assert.equal(g[3].items[0], "In 4 weeks.");
  assert.ok(g.every((x) => x.items.every((i) => !i.startsWith("-"))));
}

// Read view: a short un-bulleted line that isn't followed by a bullet is NOT a heading.
{
  const g = strict("Follow up\nIn 4 weeks");
  assert.deepEqual(g, [{ heading: "", items: ["Follow up", "In 4 weeks"] }]);
  const h = strict("In 4 weeks");
  assert.deepEqual(h, [{ heading: "", items: ["In 4 weeks"] }]);
}

// Read view: a blank line between a heading-like line and a bullet means not directly followed.
{
  const g = strict("Lumbar\n\n- Injection.");
  assert.equal(g[0].heading, "");
  assert.deepEqual(g[0].items, ["Lumbar", "Injection."]);
}

// Read view: hand-typed un-bulleted items → nothing bold (stricter than the report).
{
  const g = strict("Lumbar\nLeft L4-L5 epidural.");
  assert.ok(g.every((x) => x.heading === ""));
}

// Reports: default behavior unchanged.
{
  const g = parseRecommendationGroups("Cervical\nRight C4-C5 facet PRP injections.\nLumbar\nLeft L4-L5 epidural.");
  assert.deepEqual(g.map((x) => x.heading), ["Cervical", "Lumbar"]);
  assert.deepEqual(g[0].items, ["Right C4-C5 facet PRP injections."]);
  const html = formatSpecialistSummary([
    { specialist: "Dr. Jane Roe", recommendations: sample, sentDate: "", completedDate: "" } as unknown as Parameters<typeof formatSpecialistSummary>[0][number],
  ]);
  for (const h of ["Lumbar", "Shoulder", "Alternatives", "Follow up"]) assert.ok(html.includes(`<b>${h}</b>`), h);
}

console.log("recs-read-view-headings: ok");
