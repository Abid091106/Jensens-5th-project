// Where Creem sends the buyer after a checkout. The app itself stays open in the first tab,
// so this page only confirms the outcome, then closes itself (app/paid/PaidView.tsx).
import PaidView from "./PaidView";

export default async function Paid({ searchParams }: { searchParams: Promise<{ ok?: string }> }) {
  const ok = (await searchParams).ok === "1";
  return <PaidView ok={ok} />;
}
