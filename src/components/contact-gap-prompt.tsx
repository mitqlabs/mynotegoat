"use client";

import { useEffect, useRef, useState } from "react";
import { useContactCategories } from "@/hooks/use-contact-categories";
import { useContactDirectory } from "@/hooks/use-contact-directory";
import { isSelfRepresentedAttorney } from "@/lib/attorney-picker";
import { resolveCategoryHint } from "@/lib/contact-categories";
import { type ContactCategory, type ContactRecord } from "@/lib/mock-data";
import { formatUsPhoneInput } from "@/lib/phone-format";
import { AddressFieldGroup } from "@/components/address-field-group";
import { ScrollLock } from "@/components/scroll-lock";

export type ContactGap = {
  name: string;
  /** Free-form category hint — e.g. "Attorney", "Specialist", "Imaging
   *  Center", or a legacy sub-category like "Pain Management". The prompt
   *  auto-resolves this to one of the fixed top-level categories and
   *  pre-fills the sub-category field if the hint was actually a sub. */
  categoryHint?: string;
  /** Optional sub-category pre-fill (e.g. "Orthopedic"). Shown as the
   *  starting value when the popup opens. */
  subCategoryHint?: string;
  phone?: string;
  email?: string;
  address?: string;
  message?: string; // Custom headline, defaults based on categoryHint
};

interface ContactGapPromptProps {
  gap: ContactGap | null;
  onClose: () => void;
  onSaved?: (contact: ContactRecord) => void | Promise<void>;
}

export function ContactGapPrompt({ gap, onClose, onSaved }: ContactGapPromptProps) {
  const { subCategories, topCategories } = useContactCategories();
  const { addContact } = useContactDirectory();
  const [name, setName] = useState("");
  const [category, setCategory] = useState<ContactCategory>("Attorney");
  const [subCategory, setSubCategory] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [address, setAddress] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  // Sync local form state when a new `gap` arrives (popup opens or target
  // patient/entry changes). React's lint rule flags this as a cascading
  // re-render but that is the intended behavior here — we're syncing an
  // external prop into local editable form state.
  useEffect(() => {
    if (!gap) return;
    /* eslint-disable react-hooks/set-state-in-effect */
    setName(gap.name);
    setPhone(formatUsPhoneInput(gap.phone ?? ""));
    setEmail(gap.email ?? "");
    setAddress(gap.address ?? "");
    setError("");
    savingRef.current = false;
    setSaving(false);
    const resolved = resolveCategoryHint(gap.categoryHint);
    setCategory(resolved.category);
    setSubCategory(gap.subCategoryHint ?? resolved.subCategory ?? "");
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [gap]);

  if (!gap) return null;

  const headline = gap.message ?? `"${gap.name}" is not in your Contacts — add them now?`;
  const availableSubs = subCategories[category] ?? [];

  const handleSave = async () => {
    if (savingRef.current) return;
    if (!name.trim()) {
      setError("Name is required.");
      return;
    }
    if (!phone.trim()) {
      setError("Phone is required.");
      return;
    }
    savingRef.current = true;
    setSaving(true);
    const result = addContact({
      name,
      category,
      subCategory: subCategory.trim() || undefined,
      phone,
      email,
      address,
    });
    if (!result.added) {
      savingRef.current = false;
      setSaving(false);
      setError(result.reason ?? "Could not save contact.");
      return;
    }
    try {
      await onSaved?.(result.contact);
    } catch {
      // The existing save queue and save badge report a failed cloud write.
    }
    onClose();
  };

  return (
    <div className="modal-overlay fixed inset-0 z-[60] flex items-start justify-center overflow-y-auto bg-[rgba(15,46,70,0.5)] px-4 py-8">
      <ScrollLock />
      <section className="w-full max-w-lg rounded-2xl border border-[var(--line-soft)] bg-white p-5 shadow-[0_18px_46px_rgba(14,41,62,0.25)]">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h4 className="text-lg font-semibold">Add to Contacts</h4>
            <p className="mt-1 text-sm text-[var(--text-muted)]">{headline}</p>
          </div>
          <button
            className="btn btn-secondary btn-sm"
            onClick={onClose}
            type="button"
          >
            Skip
          </button>
        </div>

        <div className="mt-4 grid gap-3">
          <label className="grid gap-1">
            <span className="text-sm font-semibold text-[var(--text-muted)]">Name *</span>
            <input
              className="rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2"
              onChange={(e) => setName(e.target.value)}
              value={name}
            />
          </label>
          <label className="grid gap-1">
            <span className="text-sm font-semibold text-[var(--text-muted)]">Category</span>
            <select
              className="rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2"
              onChange={(e) => {
                const next = e.target.value as ContactCategory;
                setCategory(next);
                // Clear sub-category when switching top-level to avoid
                // mismatched labels (e.g. Orthopedic under Imaging Center).
                setSubCategory("");
              }}
              value={category}
            >
              {topCategories.map((c) => (
                <option key={c.key} value={c.key}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          <label className="grid gap-1">
            <span className="text-sm font-semibold text-[var(--text-muted)]">
              Sub-Category (optional)
            </span>
            <input
              className="rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2"
              list={`contact-subcategory-options-${category.replace(/\s+/g, "-")}`}
              onChange={(e) => setSubCategory(e.target.value)}
              placeholder={
                category === "Specialist"
                  ? "e.g. Pain Management, Orthopedic, Neurologist…"
                  : category === "Acute Care"
                    ? "e.g. Hospital, Emergency Room, Urgent Care"
                    : "Optional — type or pick"
              }
              value={subCategory}
            />
            <datalist
              id={`contact-subcategory-options-${category.replace(/\s+/g, "-")}`}
            >
              {availableSubs.map((s) => (
                <option key={s} value={s} />
              ))}
            </datalist>
          </label>
          <label className="grid gap-1">
            <span className="text-sm font-semibold text-[var(--text-muted)]">Phone *</span>
            <input
              className="rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2"
              inputMode="numeric"
              maxLength={12}
              onChange={(e) => setPhone(formatUsPhoneInput(e.target.value))}
              placeholder="(555) 555-5555"
              value={phone}
            />
          </label>
          <label className="grid gap-1">
            <span className="text-sm font-semibold text-[var(--text-muted)]">Email</span>
            <input
              className="rounded-xl border border-[var(--line-soft)] bg-white px-3 py-2"
              onChange={(e) => setEmail(e.target.value)}
              value={email}
            />
          </label>
          <div className="grid gap-1">
            <span className="text-sm font-semibold text-[var(--text-muted)]">Address</span>
            <AddressFieldGroup onChange={setAddress} value={address} />
          </div>
          {error && <p className="text-sm font-semibold text-[#b43b34]">{error}</p>}
        </div>

        <div className="mt-4 flex justify-end gap-2">
          <button
            className="btn btn-secondary"
            disabled={saving}
            onClick={onClose}
            type="button"
          >
            Skip
          </button>
          <button
            className="btn btn-primary"
            disabled={saving}
            onClick={handleSave}
            type="button"
          >
            Save Contact
          </button>
        </div>
      </section>
    </div>
  );
}

// Utility: given a name, search a contact list for a match in a given category.
export function findContactByName(
  contacts: { id: string; name: string; category: string }[],
  name: string,
  categoryHint?: string,
) {
  const normalized = name.trim().toLowerCase();
  if (!normalized || normalized === "self") return null;
  const hint = categoryHint?.trim().toLowerCase();
  return (
    contacts.find((c) => c.name.trim().toLowerCase() === normalized && (!hint || c.category.toLowerCase() === hint)) ??
    contacts.find((c) => c.name.trim().toLowerCase() === normalized) ??
    null
  );
}

function attorneyLookupKey(value: string) {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * After Create Patient or + Case / Add Case, offer the shared Add to Contacts
 * popup when that attorney is not already an Attorney contact. Blank, SELF,
 * and placeholder names are not contacts. Phone is optional here so the popup
 * can still collect it.
 */
export function attorneyContactGap(
  contacts: { id: string; name: string; category: string }[],
  attorney: string,
  phone?: string,
): ContactGap | null {
  const name = attorney.trim().replace(/\s+/g, " ");
  if (!name || name === "—" || name === "-" || isSelfRepresentedAttorney(name)) return null;
  const exists = contacts.some(
    (contact) => attorneyLookupKey(contact.category) === "attorney" && attorneyLookupKey(contact.name) === attorneyLookupKey(name),
  );
  if (exists) return null;
  return {
    name,
    categoryHint: "Attorney",
    phone: phone?.trim() || undefined,
    message: `"${name}" isn't in your Contacts yet — add them now?`,
  };
}
