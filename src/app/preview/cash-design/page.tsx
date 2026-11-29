import { CashDesignPreview } from "@/components/cash-design-preview";

/**
 * Fixture screens for the cash-patient layout. Fictional people only.
 * This route does not read or write the database.
 */
export default async function CashDesignPreviewPage({
  searchParams,
}: {
  searchParams: Promise<{ screen?: string }>;
}) {
  const params = await searchParams;
  const allowed = ["mixed", "pi", "chooser", "workspace", "pi-file"] as const;
  const screen = allowed.includes(params.screen as (typeof allowed)[number]) ? (params.screen as (typeof allowed)[number]) : "cash";
  return <CashDesignPreview screen={screen} />;
}
