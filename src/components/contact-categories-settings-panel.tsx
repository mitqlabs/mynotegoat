"use client";

import { useState } from "react";
import { useContactCategories } from "@/hooks/use-contact-categories";
import { useContactDirectory } from "@/hooks/use-contact-directory";
import { appConfirm } from "@/components/app-dialog";

/**
 * Settings → Templates → Contacts: the office's top-level contact
 * categories in a 3-column grid. Offices can add, rename, and remove
 * top-level categories, and manage the sub-categories under each one.
 */
export function ContactCategoriesSettingsPanel() {
  const {
    topCategories,
    subCategories,
    addSubCategory,
    removeSubCategory,
    addTopCategory,
    renameTopCategory,
    removeTopCategory,
    countContactsInCategory,
  } = useContactCategories();
  // Subscribe so the contact counts stay current.
  useContactDirectory();

  const [error, setError] = useState("");
  const [newCategoryDraft, setNewCategoryDraft] = useState("");
  const [subDrafts, setSubDrafts] = useState<Record<string, string>>({});
  const [renamingKey, setRenamingKey] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

  const handleAddCategory = () => {
    const result = addTopCategory(newCategoryDraft);
    if (!result.ok) {
      setError(result.reason);
      return;
    }
    setError("");
    setNewCategoryDraft("");
  };

  const startRename = (key: string, label: string) => {
    setRenamingKey(key);
    setRenameDraft(label);
    setError("");
  };

  const handleRename = () => {
    if (renamingKey === null) return;
    const result = renameTopCategory(renamingKey, renameDraft);
    if (!result.ok) {
      setError(result.reason);
      return;
    }
    setError("");
    setRenamingKey(null);
    setRenameDraft("");
  };

  const handleRemoveCategory = async (key: string, label: string) => {
    const used = countContactsInCategory(key);
    if (used > 0) {
      setError(
        `"${label}" is used by ${used} ${used === 1 ? "contact" : "contacts"}. Move or remove ${used === 1 ? "it" : "them"} first.`,
      );
      return;
    }
    if (!(await appConfirm(`Remove the category "${label}"?`))) return;
    const result = removeTopCategory(key);
    setError(result.ok ? "" : result.reason);
  };

  const handleAddSub = (category: string) => {
    const result = addSubCategory(category, subDrafts[category] ?? "");
    if (!result.ok) {
      setError(result.reason);
      return;
    }
    setError("");
    setSubDrafts((current) => ({ ...current, [category]: "" }));
  };

  const handleRemoveSub = (category: string, label: string) => {
    const result = removeSubCategory(category, label);
    setError(result.ok ? "" : result.reason);
  };

  return (
    <div className="space-y-3">
      {error && <p className="text-sm font-semibold text-[#b43b34]">{error}</p>}

      <div className="flex flex-wrap items-end gap-2">
        <label className="grid min-w-[220px] gap-1">
          <span className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
            New Category
          </span>
          <input
            className="rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2"
            onChange={(event) => setNewCategoryDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                handleAddCategory();
              }
            }}
            placeholder="e.g. Chiropractor"
            value={newCategoryDraft}
          />
        </label>
        <button className="btn btn-primary" onClick={handleAddCategory} type="button">
          Add Category
        </button>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {topCategories.map(({ key, label, builtIn }) => {
          const subs = subCategories[key] ?? [];
          const isRenaming = renamingKey === key;
          return (
            <div
              key={`contact-top-${key}`}
              className="flex flex-col rounded-xl border border-[var(--line-soft)] bg-white p-4"
            >
              <div className="mb-3 flex items-center justify-between gap-2">
                {isRenaming ? (
                  <div className="flex grow items-center gap-2">
                    <input
                      aria-label="Category Name"
                      autoFocus
                      className="min-w-0 grow rounded-xl border border-[var(--line-soft)] bg-white px-3 py-1.5"
                      onChange={(event) => setRenameDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          event.preventDefault();
                          handleRename();
                        }
                        if (event.key === "Escape") setRenamingKey(null);
                      }}
                      value={renameDraft}
                    />
                    <button className="btn btn-primary" onClick={handleRename} type="button">
                      Save
                    </button>
                    <button className="btn btn-secondary" onClick={() => setRenamingKey(null)} type="button">
                      Cancel
                    </button>
                  </div>
                ) : (
                  <>
                    <h4 className="min-w-0 truncate text-base font-semibold" title={label}>
                      {label}
                    </h4>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        className="btn btn-secondary"
                        onClick={() => startRename(key, label)}
                        type="button"
                      >
                        Rename
                      </button>
                      <button
                        className="btn btn-secondary"
                        onClick={() => void handleRemoveCategory(key, label)}
                        type="button"
                      >
                        Remove
                      </button>
                    </div>
                  </>
                )}
              </div>

              <div className="flex flex-wrap items-end gap-2">
                <label className="grid min-w-[140px] grow gap-1">
                  <span className="text-xs font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                    New Sub-Category
                  </span>
                  <input
                    className="rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2"
                    onChange={(event) =>
                      setSubDrafts((current) => ({ ...current, [key]: event.target.value }))
                    }
                    onKeyDown={(event) => {
                      if (event.key === "Enter") {
                        event.preventDefault();
                        handleAddSub(key);
                      }
                    }}
                    placeholder={
                      builtIn && key === "Specialist"
                        ? "e.g. Pain Management"
                        : builtIn && key === "Acute Care"
                          ? "e.g. Hospital"
                          : "Optional Label"
                    }
                    value={subDrafts[key] ?? ""}
                  />
                </label>
                <button className="btn btn-primary" onClick={() => handleAddSub(key)} type="button">
                  Add
                </button>
              </div>

              {subs.length === 0 ? (
                <p className="mt-3 text-sm text-[var(--text-muted)]">No sub-categories yet.</p>
              ) : (
                <div className="mt-3 flex flex-wrap gap-2">
                  {subs.map((sub) => (
                    <span
                      key={`${key}-sub-${sub}`}
                      className="inline-flex items-center gap-1 rounded-full border border-[var(--line-soft)] bg-[var(--bg-soft)] px-2.5 py-1 text-xs font-semibold"
                    >
                      {sub}
                      <button
                        className="text-[var(--text-muted)] hover:text-red-500"
                        onClick={() => handleRemoveSub(key, sub)}
                        title={`Remove "${sub}"`}
                        type="button"
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
