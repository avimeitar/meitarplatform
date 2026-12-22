/**
 * A colour for each person on the meetings calendar, so a glance shows who holds the day.
 * Colours follow the order people joined, so a person keeps theirs from week to week.
 */
export const PERSON_COLORS: { bg: string; bd: string; ink: string }[] = [
  { bg: "#E3EDFF", bd: "#2563EB", ink: "#0B2A66" }, // blue
  { bg: "#DDF5E6", bd: "#16A34A", ink: "#0A4A24" }, // green
  { bg: "#EEE5FF", bd: "#7C3AED", ink: "#3B1A80" }, // purple
  { bg: "#FFE9D6", bd: "#EA580C", ink: "#5C2300" }, // orange
  { bg: "#FDE2EF", bd: "#DB2777", ink: "#6B0F3A" }, // pink
  { bg: "#D7F4F2", bd: "#0D9488", ink: "#08403B" }, // teal
  { bg: "#FFF3C4", bd: "#CA8A04", ink: "#4A3500" }, // yellow
  { bg: "#FDE3E3", bd: "#DC2626", ink: "#6B1111" }, // red
  { bg: "#E0E7FF", bd: "#4F46E5", ink: "#23206B" }, // indigo
  { bg: "#F1E7DD", bd: "#92562B", ink: "#45270F" }, // brown
  { bg: "#ECF7D2", bd: "#65A30D", ink: "#2E4A07" }, // lime
  { bg: "#E0F2FE", bd: "#0284C7", ink: "#0C3A5C" }, // sky
];
/** someone with no user here (a rep's name from Fireberry), or no one */
export const NO_PERSON_COLOR = -1;

/** user id → its colour's index, by the order people joined */
export function colorIndex(userIdsByJoin: string[]): Map<string, number> {
  return new Map(userIdsByJoin.map((id, i) => [id, i % PERSON_COLORS.length]));
}
