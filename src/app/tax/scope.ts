// Which campaign the tax refunds screens show: income tax refunds, capital gains tax (מס שבח), or both.
// Kept in a cookie, so it stays as chosen from screen to screen.
import { cookies } from "next/headers";
import { isTaxTopic, TAX_SCOPE_COOKIE, type TaxScope } from "@/lib/taxStatus";

export async function taxScope(): Promise<TaxScope> {
  const v = (await cookies()).get(TAX_SCOPE_COOKIE)?.value;
  return isTaxTopic(v) ? v : "all";
}
