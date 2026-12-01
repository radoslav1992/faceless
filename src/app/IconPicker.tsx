import { useMemo, useState } from "react";
import { Ban } from "lucide-react";
import { Modal } from "../ui";
import { t } from "../../shared/i18n";
import { iconCategories, iconLibrary, iconPath, type IconCategory } from "../../shared/icons";

/** An icon of the library (shared/icons.ts), drawn as the graphics draw it: stroked on its 24-unit grid. */
export function LibraryIcon({ id, size = 22 }: { id: string; size?: number }) {
  const d = iconPath(id);
  if (!d) return null;
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>;
}

/**
 * Chooses an icon of the library for a graphic, or none: a button that shows the choice and opens the library,
 * searched by what an icon shows (in the site's language or in English) and browsed by category.
 */
export function IconPicker({ value, onChange, label = "Icon" }: { value: string; onChange: (id: string) => void; label?: string }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const found = useMemo(() => {
    const q = query.trim().toLocaleLowerCase();
    return q ? iconLibrary.filter((i) => `${i.id} ${i.label} ${t(i.label)}`.toLocaleLowerCase().includes(q)) : iconLibrary;
  }, [query]);
  const pick = (id: string) => { onChange(id); setOpen(false); setQuery(""); };
  return (
    <>
      <button type="button" className="btn sm icon-choice" onClick={() => setOpen(true)} aria-label={value ? `${t(label)}: ${t(iconLibrary.find((i) => i.id === value)?.label ?? value)}` : t(label)} title={t(label)}>
        {value && iconPath(value) ? <LibraryIcon id={value} size={18} /> : <span className="muted small">{label}</span>}
      </button>
      {open && (
        <Modal wide title="Icon library" onClose={() => setOpen(false)}>
          <div className="stack">
            <input className="input" type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("Search: bank, home, warning…")} aria-label="Search the icons" />
            <div className="row">
              <button type="button" className="btn sm" aria-pressed={!value} onClick={() => pick("")}><Ban size={14} aria-hidden="true" /> No icon</button>
            </div>
            {!found.length && <p className="muted small">No icon is called that. Try another word.</p>}
            {(Object.keys(iconCategories) as IconCategory[]).map((category) => {
              const icons = found.filter((i) => i.category === category);
              if (!icons.length) return null;
              return (
                <section key={category} className="stack" style={{ gap: 6 }}>
                  <h3 className="small muted" style={{ fontWeight: 600 }}>{iconCategories[category]}</h3>
                  <div className="icon-grid">
                    {icons.map((i) => (
                      <button key={i.id} type="button" className="icon-cell" aria-pressed={value === i.id} title={t(i.label)} aria-label={t(i.label)} onClick={() => pick(i.id)}>
                        <LibraryIcon id={i.id} size={26} />
                      </button>
                    ))}
                  </div>
                </section>
              );
            })}
          </div>
        </Modal>
      )}
    </>
  );
}
