-- The site's own icons for the explainer graphics (server/graphic-icons.ts, shared/icons.ts): collections of SVG
-- files an administrator uploads in Admin → Icons, kept as plain path data on a 24-unit grid (never the file itself)
-- and offered beside the built-in library, to people and to the planner.
-- Additive: apply it before or after the code that uses it (without it there are only the built-in icons).
CREATE TABLE graphic_icons (
  id TEXT PRIMARY KEY, collection TEXT NOT NULL, label TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('stroke','fill')), path TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL
);
CREATE INDEX graphic_icons_collection ON graphic_icons(collection, label);
