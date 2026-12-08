import { DemoPasscodeBox } from "@/components/demo-passcode-box";

export const metadata = {
  title: "Demo Passcode | My Note Goat",
  robots: { index: false, follow: false },
};

/** /demo used to sign visitors straight in. Now it asks for the demo passcode. */
export default function DemoPage() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-[var(--bg-app)] p-6">
      <DemoPasscodeBox />
    </div>
  );
}
