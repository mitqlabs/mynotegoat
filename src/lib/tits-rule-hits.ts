/**
 * T.I.T.S. rule hit reporter. Deterministic code calls noteTitsRule("ROM-02")
 * where a rule actually does its work. The server installs a collector
 * (mcp/tits-rule-usage.ts); in the browser this is a no-op. Only the permanent
 * Rule ID is ever passed: never patient data.
 */
type Sink = (ruleId: string) => void;

const holder = globalThis as unknown as { __titsRuleSink?: Sink };

export function setTitsRuleSink(sink: Sink): void {
  holder.__titsRuleSink = sink;
}

export function noteTitsRule(...ruleIds: string[]): void {
  const sink = holder.__titsRuleSink;
  if (!sink) return;
  for (const id of ruleIds) {
    try {
      sink(id);
    } catch {
      // counting must never break a clinical call
    }
  }
}
