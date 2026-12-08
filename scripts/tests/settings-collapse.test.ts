/**
 * Settings group headers must open AND close on tap, including wrapper
 * groups (Office Settings, Templates, Macros, Admin) on a focused tab.
 * Run:  node --experimental-strip-types scripts/tests/settings-collapse.test.ts
 */
import assert from "node:assert/strict";
import type { SettingsSectionKey } from "../../src/lib/settings-catalog";
import { settingsSectionIsOpen, settingsTabWrappers } from "../../src/lib/settings-collapse";

let passed = 0;
const test = (name: string, fn: () => void) => { fn(); passed++; console.log(`ok - ${name}`); };

const expanded = (over: Partial<Record<SettingsSectionKey, boolean>> = {}) =>
  ({ ...over }) as Record<SettingsSectionKey, boolean>;

test("Office Settings on the Office tab starts open and closes on tap", () => {
  const touched = new Set<SettingsSectionKey>();
  const state = expanded();
  const open = () => settingsSectionIsOpen({ key: "officeSettings", expanded: state, touched, activeTab: "office", searchActive: false });
  assert.equal(open(), true, "starts open on its tab");
  // tap: store the opposite of what is shown, mark touched
  state.officeSettings = !open();
  touched.add("officeSettings");
  assert.equal(open(), false, "closes on tap");
  state.officeSettings = !open();
  assert.equal(open(), true, "opens again on the next tap");
});

test("Templates on the Templates tab closes on tap", () => {
  const touched = new Set<SettingsSectionKey>(["templates"]);
  assert.equal(settingsSectionIsOpen({ key: "templates", expanded: expanded({ templates: false }), touched, activeTab: "templates", searchActive: false }), false);
});

test("Schedule and its Office Hours close on tap on the Office tab", () => {
  assert.equal(settingsSectionIsOpen({ key: "schedule", expanded: expanded({ schedule: true }), touched: new Set(), activeTab: "office", searchActive: false }), true);
  assert.equal(settingsSectionIsOpen({ key: "schedule", expanded: expanded({ schedule: false }), touched: new Set(["schedule"]), activeTab: "office", searchActive: false }), false);
  assert.equal(settingsSectionIsOpen({ key: "scheduleHours", expanded: expanded({ scheduleHours: false }), touched: new Set(["scheduleHours"]), activeTab: "office", searchActive: false }), false);
});

test("Everything tab: wrappers start closed", () => {
  assert.equal(settingsSectionIsOpen({ key: "officeSettings", expanded: expanded(), touched: new Set(), activeTab: "all", searchActive: false }), false);
});

test("Search opens matches until the user closes one", () => {
  assert.equal(settingsSectionIsOpen({ key: "schedule", expanded: expanded(), touched: new Set(), activeTab: "all", searchActive: true }), true);
  assert.equal(settingsSectionIsOpen({ key: "schedule", expanded: expanded({ schedule: false }), touched: new Set(["schedule"]), activeTab: "all", searchActive: true }), false);
});

test("Each tab reopens its own wrapper group when you switch to it", () => {
  assert.deepEqual(settingsTabWrappers("office"), ["officeSettings"]);
  assert.deepEqual(settingsTabWrappers("macros"), ["macros"]);
  assert.deepEqual(settingsTabWrappers("templates"), ["templates"]);
  assert.deepEqual(settingsTabWrappers("account"), ["admin"]);
  assert.deepEqual(settingsTabWrappers("all"), []);
});

console.log(`${passed} passed`);
