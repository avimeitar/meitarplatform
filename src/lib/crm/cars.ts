// A meeting's car numbers, for the parking: a client may come with more than one car.
// They are kept in the one field, separated by commas, so the meetings that have one keep it as it is.

export const MAX_CARS = 6;
const ONE_CAR = /^[0-9A-Za-z\u0590-\u05FF -]{2,20}$/;

/** "12-345-67, 89-012-34" as the cars in it. */
export function splitCars(v: string | null | undefined): string[] {
  return (v ?? "")
    .split(",")
    .map((c) => c.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

/** The cars as one field, or null for none. Throws a message the screen can show when one is not a car number. */
export function joinCars(cars: string[]): string | null {
  // two cars typed into one field with a comma are two cars
  const clean = cars.flatMap((c) => splitCars(c));
  if (clean.length > MAX_CARS) throw new Error(`אפשר עד ${MAX_CARS} רכבים בפגישה`);
  const bad = clean.find((c) => !ONE_CAR.test(c));
  if (bad) throw new Error(`מספר הרכב ״${bad.slice(0, 20)}״ לא תקין: ספרות, אותיות ומקפים בלבד`);
  // the same car twice is one car
  const seen = new Set<string>();
  const unique = clean.filter((c) => {
    const k = c.replace(/[\s-]/g, "").toLowerCase();
    return seen.has(k) ? false : (seen.add(k), true);
  });
  return unique.length ? unique.join(", ") : null;
}
