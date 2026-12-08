/**
 * Copy Code copies the full saved Device code in the same tap.
 * Run: npx tsx scripts/tests/copy-device-code.test.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { copyTextNow } from "../../src/lib/copy-text-now";

type FakeField = {
  tag: string;
  value: string;
  style: Record<string, string>;
  contentEditable: string;
  setAttribute: (name: string, value: string) => void;
  focus: () => void;
  select: () => void;
  setSelectionRange: (start: number, end: number) => void;
  attrs: Record<string, string>;
  focused: boolean;
  selected: boolean;
  range: [number, number] | null;
};

function installDocument(execResult: boolean | Error) {
  const fields: FakeField[] = [];
  const body = {
    children: [] as FakeField[],
    appendChild(el: FakeField) {
      this.children.push(el);
      return el;
    },
    removeChild(el: FakeField) {
      this.children = this.children.filter((child) => child !== el);
      return el;
    },
  };
  let copied = "";
  const document = {
    body,
    createElement(tag: string): FakeField {
      const field: FakeField = {
        tag,
        value: "",
        style: {},
        contentEditable: "false",
        attrs: {},
        focused: false,
        selected: false,
        range: null,
        setAttribute(name, value) {
          field.attrs[name] = value;
        },
        focus() {
          field.focused = true;
        },
        select() {
          field.selected = true;
        },
        setSelectionRange(start, end) {
          field.range = [start, end];
        },
      };
      fields.push(field);
      return field;
    },
    getSelection() {
      return null;
    },
    execCommand(command: string) {
      assert.equal(command, "copy");
      const field = body.children[0];
      if (execResult instanceof Error) throw execResult;
      if (execResult && field) copied = field.value;
      return execResult === true;
    },
  };
  (globalThis as { document?: typeof document }).document = document;
  return {
    fields,
    body,
    getCopied: () => copied,
    cleanup() {
      delete (globalThis as { document?: typeof document }).document;
    },
  };
}

const saved = `ngr_${"ab".repeat(32)}`;

{
  const dom = installDocument(true);
  try {
    assert.equal(copyTextNow(saved), true);
    assert.equal(dom.getCopied(), saved, "the full saved code is copied");
    assert.equal(dom.body.children.length, 0, "the hidden field is removed");
    const field = dom.fields[0];
    assert.equal(field.tag, "textarea");
    assert.equal(field.attrs.readonly, "");
    assert.equal(field.focused, true);
    assert.equal(field.selected, true);
    assert.deepEqual(field.range, [0, saved.length]);
    assert.equal(field.style.position, "fixed");
    assert.equal(field.style.opacity, "0");
  } finally {
    dom.cleanup();
  }
}

{
  const dom = installDocument(false);
  try {
    assert.equal(copyTextNow(saved), false);
    assert.equal(dom.getCopied(), "");
  } finally {
    dom.cleanup();
  }
}

{
  const dom = installDocument(new Error("not allowed"));
  try {
    assert.equal(copyTextNow(saved), false);
  } finally {
    dom.cleanup();
  }
}

assert.equal(copyTextNow(""), false, "an empty value is not copied");

const helper = readFileSync("src/lib/copy-text-now.ts", "utf8");
assert.match(helper, /execCommand\("copy"\)/);
assert.doesNotMatch(helper, /localStorage/);
assert.doesNotMatch(helper, /await /);

const section = readFileSync("src/components/create-shortcut-section.tsx", "utf8");
assert.match(section, /copyTextNow\(code\.code\)/);
assert.match(section, /Copy in this tap/);
assert.doesNotMatch(section, /navigator\.clipboard/);
assert.doesNotMatch(section, /await copyTextNow/);
assert.match(section, /postShortcut\(\{ deviceId \}\)/);
assert.match(section, /payload\.deviceCode/);
assert.doesNotMatch(section, /localStorage/);
assert.match(section, /MASKED_DEVICE_CODE/);
assert.match(section, /\{MASKED_DEVICE_CODE\}/);
assert.doesNotMatch(section, /data-testid="device-code"[\s\S]{0,80}\{code(\.code)?\}/);
assert.doesNotMatch(section, /data-testid="get-new-code"[\s\S]{0,400}\{code(\.code)?\}/);
assert.match(section, /Get a new code/);
assert.match(section, /copyStatus === "copied" \? "Copied"/);
assert.match(section, /Couldn't copy the code\. Try again\./);
assert.match(section, /data-testid="copy-device-code-error"/);
assert.doesNotMatch(section, /\b(the|your|this) phone\b/i);
assert.doesNotMatch(section, /bg-blue|bg-white|#fef9e7|bg-amber/);

const hook = section.slice(section.indexOf("export function useSavedDeviceCode"), section.indexOf("export function AutomationOnceSteps"));
assert.match(hook, /postShortcut/);
assert.doesNotMatch(hook, /localStorage/);
assert.match(hook, /setDeviceCode\(payload\.deviceCode\)/);

console.log("copy-device-code: all checks passed");
