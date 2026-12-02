import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { Ban } from "lucide-react";
import { Modal } from "../ui";
import { api } from "../lib";
import { t } from "../../shared/i18n";
import { customIcons, iconCategories, iconLabel, iconLibrary, iconMode, iconPath, registerIcons, type CustomIcon, type IconCategory } from "../../shared/icons";

// The site's own icons (Admin → Icons) are asked for once and made known to the library; whatever draws icons (the
// picker, a clip's preview) uses them from there. Without them (signed out, offline) there are the built-in icons.
let asked: Promise<void> | null = null, offered: CustomIcon[] = [];
const none: CustomIcon[] = [];
const watchers = new Set<() => void>();
/** Asks for the site's own icons (once, or `again` after they changed). */
export function loadOwnIcons(again = false) {
  if (asked && !again) return asked;
  asked = api<{ icons: CustomIcon[] }>("/graphics/icons").then((r) => {
    registerIcons(r.icons);
    offered = customIcons();
    watchers.forEach((w) => w());
  }).catch(() => { asked = null; });
  return asked;
}
/** Makes the site's own icons known to what draws here; answers with the ones offered, again when they arrive or change. */
export function useOwnIcons() {
  const icons = useSyncExternalStore((w) => { watchers.add(w); return () => { watchers.delete(w); }; }, () => offered, () => none);
  useEffect(() => { void loadOwnIcons(); }, []);
  return icons;
}

/** An icon of the library (shared/icons.ts), drawn as the graphics draw it: stroked or filled on its 24-unit grid. */
export function LibraryIcon({ id, size = 22 }: { id: string; size?: number }) {
  const d = iconPath(id);
  if (!d) return null;
  return iconMode(id) === "fill"
    ? <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" stroke="none" aria-hidden="true"><path d={d} /></svg>
    : <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>;
}

type Shown = { id: string; label: string; said: string; group: string };
/**
 * Chooses an icon of the library for a graphic, or none: a button that shows the choice and opens the library,
 * searched by what an icon shows (in the site's language or in English) and browsed by collection (the site's own
 * first) and category.
 */
export function IconPicker({ value, onChange, label = "Icon" }: { value: string; onChange: (id: string) => void; label?: string }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const own = useOwnIcons();
  const groups = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    const all: Shown[] = [
      // An own icon is called what its administrator called it; a built-in one is translated.
      ...own.map((i) => ({ id: i.id, label: i.label, said: `${i.label} ${i.collection}`, group: i.collection })),
      ...iconLibrary.map((i) => ({ id: i.id, label: t(i.label), said: `${i.id} ${i.label} ${t(i.label)}`, group: t(iconCategories[i.category as IconCategory]) })),
    ];
    const out = new Map<string, Shown[]>();
    for (const i of all) if (!q || i.said.toLocaleLowerCase().includes(q)) out.set(i.group, [...(out.get(i.group) ?? []), i]);
    return [...out];
  }, [query, own]);
  const pick = (id: string) => { onChange(id); setOpen(false); setQuery(""); };
  const chosen = value ? iconLabel(value) : undefined;
  return (
    <>
      <button type="button" className="btn sm icon-choice" onClick={() => setOpen(true)} aria-label={value ? `${t(label)}: ${chosen ? t(chosen) : value}` : t(label)} title={t(label)}>
        {value && iconPath(value) ? <LibraryIcon id={value} size={18} /> : <span className="muted small">{label}</span>}
      </button>
      {open && (
        <Modal wide title="Icon library" onClose={() => setOpen(false)}>
          <div className="stack">
            <input className="input" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("Search: bank, home, warning…")} aria-label="Search the icons" />
            <div className="row">
              <button type="button" className="btn sm" aria-pressed={!value} onClick={() => pick("")}><Ban size={14} aria-hidden="true" /> No icon</button>
            </div>
            {!groups.length && <p className="muted small">No icon is called that. Try another word.</p>}
            {groups.map(([group, icons]) => (
              <section key={group} className="stack" style={{ gap: 6 }}>
                <h3 className="small muted" style={{ fontWeight: 600 }} translate="no">{group}</h3>
                <div className="icon-grid">
                  {icons.map((i) => (
                    <button key={i.id} type="button" className="icon-cell" aria-pressed={value === i.id} title={i.label} aria-label={i.label} translate="no" onClick={() => pick(i.id)}>
                      <LibraryIcon id={i.id} size={26} />
                    </button>
                  ))}
                </div>
              </section>
            ))}
          </div>
        </Modal>
      )}
    </>
  );
}
