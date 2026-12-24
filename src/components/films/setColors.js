// Each set's colour in the gallery editor (Avira, 2026-12-24, the owner's choice): the frame of a photo that is already
// in a set, where photos of several sets are shown together, and the dot next to the set's name. By the set's name, as
// the studio's presets; a set of another name is grey. The yellow is a cold one and the gold a brown one, so the teaser
// and the outdoor photos can be told apart at a glance.
const COLORS = {
  "התארגנות": { frame: "#ef4444", text: "#ffffff" },
  "צילומי חוץ": { frame: "#ffee33", text: "#111827" },
  "משפחות": { frame: "#22c55e", text: "#111827" },
  "טקס חופה": { frame: "#3b82f6", text: "#ffffff" },
  "מסיבה": { frame: "#a855f7", text: "#ffffff" },
  "אולם": { frame: "#ff7ac0", text: "#111827" },
  "טיזר": { frame: "#c08a1e", text: "#111827" },
};
const OTHER = { frame: "#94a3b8", text: "#111827" };

/** `{ frame, text }` of a set by its name: the frame's colour, and the text colour readable on it. */
export const setColor = (name) => COLORS[String(name || "").replace(/\s+/g, " ").trim()] || OTHER;
