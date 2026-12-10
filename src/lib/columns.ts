// Which columns a list shows: each person picks their own, per list, and the choice is kept in a cookie
// so the page comes from the server already without the hidden columns.
import { cookies } from "next/headers";
import { columnsCookie } from "./columns-shared";

export { columnsCookie };

/** The columns this person hid on this list, or the list's default when they never chose. */
export async function hiddenColumns(table: string, defaults: string[] = []): Promise<string[]> {
  const v = (await cookies()).get(columnsCookie(table))?.value;
  if (v === undefined) return defaults;
  return decodeURIComponent(v)
    .split(",")
    .filter((k) => /^[a-zA-Z0-9_-]{1,40}$/.test(k))
    .slice(0, 60);
}
