/**
 * A colour for each person on the meetings calendar, so a glance shows who holds the day.
 * Colours follow the order people joined, so a person keeps theirs from week to week.
 */
// no green, red or yellow: those mark a confirmed meeting, one not confirmed yet, and one waiting to be marked
export const PERSON_COLORS: { bg: string; bd: string; ink: string }[] = [
  { bg: "#E3EDFF", bd: "#2563EB", ink: "#0B2A66" }, // blue
  { bg: "#EEE5FF", bd: "#7C3AED", ink: "#3B1A80" }, // purple
  { bg: "#FFE9D6", bd: "#EA580C", ink: "#5C2300" }, // orange
  { bg: "#FDE2EF", bd: "#DB2777", ink: "#6B0F3A" }, // pink
  { bg: "#D7F4F2", bd: "#0D9488", ink: "#08403B" }, // teal
  { bg: "#F1E7DD", bd: "#92562B", ink: "#45270F" }, // brown
  { bg: "#E0F2FE", bd: "#0284C7", ink: "#0C3A5C" }, // sky
  { bg: "#FAE8FF", bd: "#C026D3", ink: "#5B0F66" }, // magenta
  { bg: "#E6EBF2", bd: "#475569", ink: "#1E293B" }, // slate
  { bg: "#E0E7FF", bd: "#4F46E5", ink: "#23206B" }, // indigo
];
/** someone with no user here (a rep's name from Fireberry), or no one */
export const NO_PERSON_COLOR = -1;

/** user id → its colour's index, by the order people joined */
export function colorIndex(userIdsByJoin: string[]): Map<string, number> {
  return new Map(userIdsByJoin.map((id, i) => [id, i % PERSON_COLORS.length]));
}
