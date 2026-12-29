/**
 * Encounter list time editor selects its full value on entry only.
 * Mock data only. Run: npx tsx scripts/tests/encounter-quick-time-input.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";

type TestEvent = {
  currentTarget: unknown;
  button: number;
  defaultPrevented: boolean;
  preventDefault: () => void;
  key?: unknown;
};
type InputProps = {
  autoFocus: boolean;
  maxLength: number;
  onFocus: (event: TestEvent) => void;
  onChange: (event: TestEvent) => void;
  onBlur: (event: TestEvent) => void;
  onKeyDown: (event: TestEvent) => void;
  onMouseDown: (event: TestEvent) => void;
  onMouseUp: (event: TestEvent) => void;
};

function harness() {
  const input = {
    value: "09:00",
    start: 5,
    end: 5,
    select() {
      this.start = 0;
      this.end = this.value.length;
    },
  };
  const document = { activeElement: null as unknown };
  const docRef = { current: false };
  const forwarded: string[] = [];
  const source = readFileSync(join(process.cwd(), "src/components/encounter-quick-time-input.tsx"), "utf8");
  const compiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2017,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
  const mod = {
    exports: {} as {
      EncounterQuickTimeInput: (props: unknown) => { props: InputProps };
    },
  };
  const jsx = (_type: unknown, props: Record<string, unknown>) => ({ props });
  runInNewContext(compiled, {
    module: mod,
    exports: mod.exports,
    document,
    require(name: string) {
      if (name === "react") return { useRef: () => docRef };
      if (name === "react/jsx-runtime") return { jsx, jsxs: jsx };
      throw new Error("Unexpected import: " + name);
    },
  });
    const props = {
    value: "09:00",
    onBlur: () => { forwarded.push("blur"); },
    onChange: () => forwarded.push("change"),
    onKeyDown: (event: { key: string }) => forwarded.push(event.key),
  };
  const render = () => mod.exports.EncounterQuickTimeInput(props).props;
  let element = render();
  const event = (extra: Record<string, unknown> = {}): TestEvent => ({
    currentTarget: input,
    button: 0,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
    ...extra,
  });
  return {
    input, document, forwarded, render, event,
    get element() { return element; },
    rerender() { element = render(); return element; },
    full() {
      assert.equal(input.start, 0);
      assert.equal(input.end, input.value.length);
    },
    caret(position: number) {
      input.start = position;
      input.end = position;
    },
  };
}

{
  const h = harness();
  assert.equal(h.element.autoFocus, true);
  assert.equal(h.element.maxLength, 11);
  h.document.activeElement = h.input;
  h.element.onFocus(h.event());
  h.full();

  h.input.value = "4";
  h.caret(1);
  h.element.onChange(h.event());
  h.rerender();
  assert.equal(h.input.start, 1);
  assert.equal(h.input.end, 1);
  assert.deepEqual(h.forwarded, ["change"]);

  // A later click in the already-open editor can place the caret.
  h.element.onMouseDown(h.event());
  h.caret(0);
  h.element.onMouseUp(h.event());
  assert.equal(h.input.start, 0);
  assert.equal(h.input.end, 0);

  h.element.onKeyDown(h.event({ key: "Enter" }));
  h.element.onKeyDown(h.event({ key: "Escape" }));
  h.element.onBlur(h.event());
  assert.deepEqual(h.forwarded, ["change", "Enter", "Escape", "blur"]);

  // Regaining focus selects everything again.
  h.element.onFocus(h.event());
  h.full();
}

{
  const h = harness();
  h.element.onMouseDown(h.event());
  h.document.activeElement = h.input;
  h.element.onFocus(h.event());
  h.full();
  // Restores the selection after the mouse release ends the focusing click.
  const up = h.event();
  h.caret(5);
  h.element.onMouseUp(up);
  assert.equal(up.defaultPrevented, true);
  h.full();

  h.element.onMouseDown(h.event());
  h.caret(2);
  h.element.onMouseUp(h.event());
  assert.equal(h.input.start, 2);
  assert.equal(h.input.end, 2);
}

{
  const list = readFileSync(join(process.cwd(), "src/components/patient-case-file.tsx"), "utf8");
  const start = list.indexOf("<EncounterQuickTimeInput");
  assert.ok(start >= 0);
  const usage = list.slice(start, list.indexOf("/>", start));
  assert.match(usage, /commitQuickTimeEdit\(appointment, true\)/);
  assert.match(usage, /cancelQuickTimeEdit\(\)/);
  assert.match(usage, /if \(quickTimeEditId === appointment.id\)/);
  assert.equal(list.split("<EncounterQuickTimeInput").length - 1, 1);
  assert.match(list, /formatTimeLabel\(appointment\.startTime\)/);
}

console.log("encounter-quick-time-input: all checks passed");
