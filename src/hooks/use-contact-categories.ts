"use client";

import { useCallback, useEffect, useState } from "react";
import { type ContactCategory } from "@/lib/mock-data";
import {
  type ContactSubCategoryMap,
  type ContactTopCategory,
  getDefaultContactSubCategories,
  getDefaultContactTopCategories,
  loadContactSubCategories,
  loadContactTopCategories,
  onContactTopCategoriesChange,
  saveContactSubCategories,
  saveContactTopCategories,
} from "@/lib/contact-categories";
import { loadContactDirectory, saveContactDirectory } from "@/lib/contact-directory";
import { onLocalChange } from "@/lib/local-sync";

type MutateResult = { ok: true } | { ok: false; reason: string };

function normalizeText(value: string) {
  return value.trim().replace(/\s+/g, " ");
}

/**
 * Contact categories hook.
 *
 * Top-level categories belong to each office: they can be added, renamed,
 * and removed. New offices (and offices that never changed the list) start
 * with the five prefilled defaults: Attorney, Imaging Center, Specialist,
 * Acute Care, Insurance Agent. Sub-categories live under each top-level.
 */
export function useContactCategories() {
  const [subCategories, setSubCategories] = useState<ContactSubCategoryMap>(
    () => loadContactSubCategories(),
  );
  const [topCategories, setTopCategories] = useState<ContactTopCategory[]>(
    () => loadContactTopCategories(),
  );

  useEffect(() => {
    const reload = () => setTopCategories(loadContactTopCategories());
    const off = onContactTopCategoriesChange(reload);
    const offCloud = onLocalChange("casemate.contact-top-categories.v1", reload);
    return () => {
      off();
      offCloud();
    };
  }, []);

  const persist = useCallback(
    (updater: (current: ContactSubCategoryMap) => ContactSubCategoryMap) => {
      setSubCategories((current) => {
        const next = updater(current);
        saveContactSubCategories(next);
        return next;
      });
    },
    [],
  );

  const persistTop = useCallback((next: ContactTopCategory[]) => {
    saveContactTopCategories(next);
    setTopCategories(loadContactTopCategories());
  }, []);

  const addSubCategory = useCallback(
    (category: ContactCategory, label: string): MutateResult => {
      const name = normalizeText(label);
      if (!name) {
        return { ok: false, reason: "Sub-category name is required." };
      }
      let wasAdded = false;
      persist((current) => {
        const list = current[category] ?? [];
        if (list.some((entry) => entry.toLowerCase() === name.toLowerCase())) {
          return current;
        }
        wasAdded = true;
        return { ...current, [category]: [...list, name] };
      });
      return wasAdded
        ? { ok: true }
        : { ok: false, reason: "Sub-category already exists." };
    },
    [persist],
  );

  const removeSubCategory = useCallback(
    (category: ContactCategory, label: string): MutateResult => {
      const target = normalizeText(label).toLowerCase();
      if (!target) {
        return { ok: false, reason: "Sub-category is required." };
      }
      let removed = false;
      persist((current) => {
        const list = current[category] ?? [];
        const filtered = list.filter(
          (entry) => entry.toLowerCase() !== target,
        );
        if (filtered.length === list.length) return current;
        removed = true;
        return { ...current, [category]: filtered };
      });
      return removed
        ? { ok: true }
        : { ok: false, reason: "Sub-category not found." };
    },
    [persist],
  );

  const nameTaken = (list: ContactTopCategory[], name: string, exceptKey?: string) =>
    list.some(
      (c) =>
        c.key !== exceptKey &&
        (c.label.toLowerCase() === name.toLowerCase() || c.key.toLowerCase() === name.toLowerCase()),
    );

  const addTopCategory = useCallback(
    (label: string): MutateResult => {
      const name = normalizeText(label);
      if (!name) return { ok: false, reason: "Category name is required." };
      const list = loadContactTopCategories();
      if (nameTaken(list, name)) return { ok: false, reason: `"${name}" already exists.` };
      persistTop([...list, { key: name, label: name, builtIn: false }]);
      return { ok: true };
    },
    [persistTop],
  );

  const renameTopCategory = useCallback(
    (key: string, label: string): MutateResult => {
      const name = normalizeText(label);
      if (!name) return { ok: false, reason: "Category name is required." };
      const list = loadContactTopCategories();
      const target = list.find((c) => c.key === key);
      if (!target) return { ok: false, reason: "Category not found." };
      if (nameTaken(list, name, key)) return { ok: false, reason: `"${name}" already exists.` };
      if (target.builtIn) {
        // Built-ins keep their stored key; only the label changes.
        persistTop(list.map((c) => (c.key === key ? { ...c, label: name } : c)));
        return { ok: true };
      }
      // Office-added categories are stored by name: move contacts and
      // sub-categories over to the new name.
      persistTop(list.map((c) => (c.key === key ? { ...c, key: name, label: name } : c)));
      const subs = loadContactSubCategories();
      if (subs[key]) {
        const { [key]: moved, ...rest } = subs;
        saveContactSubCategories({ ...rest, [name]: moved });
        setSubCategories(loadContactSubCategories());
      }
      const contacts = loadContactDirectory();
      if (contacts.some((c) => c.category === key)) {
        saveContactDirectory(contacts.map((c) => (c.category === key ? { ...c, category: name } : c)));
      }
      return { ok: true };
    },
    [persistTop],
  );

  /** How many contacts are filed under this category. */
  const countContactsInCategory = useCallback((key: string) => {
    const k = key.toLowerCase();
    return loadContactDirectory().filter((c) => (c.category ?? "").toLowerCase() === k).length;
  }, []);

  const removeTopCategory = useCallback(
    (key: string): MutateResult => {
      const list = loadContactTopCategories();
      const target = list.find((c) => c.key === key);
      if (!target) return { ok: false, reason: "Category not found." };
      if (list.length <= 1) return { ok: false, reason: "Keep at least one category." };
      const used = countContactsInCategory(key);
      if (used > 0) {
        return {
          ok: false,
          reason: `"${target.label}" is used by ${used} ${used === 1 ? "contact" : "contacts"}. Move or remove ${used === 1 ? "it" : "them"} first.`,
        };
      }
      persistTop(list.filter((c) => c.key !== key));
      return { ok: true };
    },
    [persistTop, countContactsInCategory],
  );

  const resetToDefaults = useCallback(() => {
    const defaults = getDefaultContactSubCategories();
    setSubCategories(defaults);
    saveContactSubCategories(defaults);
    persistTop(getDefaultContactTopCategories());
  }, [persistTop]);

  return {
    /** Top-level keys, in the office's order. */
    categories: topCategories.map((c) => c.key),
    /** Top-level categories with display labels. */
    topCategories,
    /** Sub-category map keyed by top-level category key. */
    subCategories,
    addSubCategory,
    removeSubCategory,
    addTopCategory,
    renameTopCategory,
    removeTopCategory,
    countContactsInCategory,
    resetToDefaults,
  };
}
