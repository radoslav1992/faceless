import { useRef, useState, type FormEvent } from "react";
import { Eye, EyeOff, Pencil, Shapes, Trash2, Upload } from "lucide-react";
import { Spinner, useToast } from "../ui";
import { del, errorText, patch, post, useApi } from "../lib";
import { ConfirmDialog, Empty } from "./pickers";
import { LibraryIcon, loadOwnIcons, useOwnIcons } from "./IconPicker";
import { iconLibrary, type CustomIcon } from "../../shared/icons";
import { SVG_MAX } from "../../shared/svg-icon";
import "./clips.css";

// Admin → Icons (server/graphic-icons.ts): the site's own icon collections for the explainer graphics. SVG files are
// uploaded into a named collection; each becomes an icon of the library, offered to people (the icon library of a
// clip's graphics) and to the planner that chooses icons by what they are called.

/** Files sent in one request. */
const BATCH = 20;
type Failed = { name: string; error: string };

export function IconsTab() {
  const toast = useToast();
  const { data, loading, error, reload } = useApi<{ icons: CustomIcon[]; max: number }>("/admin/icons");
  const [collection, setCollection] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<Failed[]>([]);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [removing, setRemoving] = useState<{ collection: string } | { icon: CustomIcon } | null>(null);
  const files = useRef<HTMLInputElement>(null);
  const icons = data?.icons ?? [];
  // What draws icons here (and the icon library people choose from) is told about every change.
  useOwnIcons();
  const changed = async () => { await Promise.all([reload(), loadOwnIcons(true)]); };
  const collections = [...new Set(icons.map((i) => i.collection))];
  const upload = async (e: FormEvent) => {
    e.preventDefault();
    const chosen = [...(files.current?.files ?? [])], name = collection.trim();
    if (busy || !chosen.length || !name) return;
    setBusy(true);
    setFailed([]);
    const problems: Failed[] = [];
    let added = 0;
    try {
      const read: { name: string; svg: string }[] = [];
      for (const f of chosen) {
        if (f.size > SVG_MAX) problems.push({ name: f.name, error: "The file is too large for an icon." });
        else read.push({ name: f.name, svg: await f.text() });
      }
      for (let i = 0; i < read.length; i += BATCH) {
        const r = await post<{ added: CustomIcon[]; failed: Failed[] }>("/admin/icons", { collection: name, icons: read.slice(i, i + BATCH) });
        added += r.added.length;
        problems.push(...r.failed);
      }
      if (added) toast(`${added} icon${added === 1 ? "" : "s"} added to ${name}.`, "good");
      else if (!problems.length) toast("Nothing was added.", "info");
      if (files.current) files.current.value = "";
    } catch (err) {
      toast(errorText(err), "bad");
    } finally {
      setFailed(problems);
      setBusy(false);
      await changed();
    }
  };
  const change = async (icon: CustomIcon, changes: Partial<Pick<CustomIcon, "label" | "active">>, done?: string) => {
    try {
      await patch(`/admin/icons/${icon.id}`, changes);
      await changed();
      if (done) toast(done, "good");
    } catch (e) {
      toast(errorText(e), "bad");
    }
  };
  return (
    <div className="stack" style={{ gap: 20 }}>
      <section aria-labelledby="icons-title" className="stack" style={{ gap: 14 }}>
        <div className="section-head">
          <div>
            <h2 id="icons-title">Icons</h2>
            <p className="muted small" style={{ margin: 0 }}>
              Your own icon collections for the explainer graphics, beside the {iconLibrary.length} built-in icons. People choose them in a clip's icon library, and the planner
              picks them by what they are called, so name each one for what it shows. Hidden icons aren't offered, but videos that have one keep it.
            </p>
          </div>
        </div>
        <form className="card stack" style={{ gap: 12 }} onSubmit={(e) => void upload(e)}>
          <div className="row wrap" style={{ gap: 12, alignItems: "end" }}>
            <label className="stack" style={{ gap: 4, flex: "1 1 200px" }}><span className="small">Collection</span>
              <input className="input" list="icon-collections" maxLength={40} required value={collection} onChange={(e) => setCollection(e.target.value)} placeholder="History, My brand…" />
              <datalist id="icon-collections">{collections.map((c) => <option key={c} value={c} />)}</datalist>
            </label>
            <label className="stack" style={{ gap: 4, flex: "2 1 260px" }}><span className="small">SVG files</span>
              <input ref={files} className="input" type="file" accept=".svg,image/svg+xml" multiple required />
            </label>
            <button type="submit" className="btn primary" disabled={busy}>{busy ? <span className="spinner" aria-hidden="true" /> : <Upload size={16} aria-hidden="true" />}Add icons</button>
          </div>
          <p className="muted small" style={{ margin: 0 }}>
            One icon per file, named after the file. Icons are drawn in one colour, the colour of the graphics' style: line icons and solid icons both work, while colours, gradients, text
            and pictures inside a file are left out. Upload only icons whose licence lets you use them in a product people make videos with.
          </p>
          {!!failed.length && (
            <div className="notice warn small" role="alert">
              <strong>{failed.length} file{failed.length === 1 ? " wasn't" : "s weren't"} added:</strong>
              <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>{failed.map((f, i) => <li key={i}><span translate="no">{f.name}</span>: {f.error}</li>)}</ul>
            </div>
          )}
        </form>
        {loading ? <div className="loading-page"><Spinner label="Loading icons" /></div> : error ? (
          <div className="notice bad" role="alert">{error} <button type="button" className="link" onClick={() => void reload()}>Try again</button></div>
        ) : !icons.length ? (
          <Empty icon={<Shapes size={24} />} title="No own icons yet">Add SVG files above: a set you bought, drew, or had made for your subject.</Empty>
        ) : collections.map((name) => {
          const mine = icons.filter((i) => i.collection === name);
          return (
            <section key={name} className="card stack" style={{ gap: 12 }} aria-label={name}>
              <div className="row between wrap" style={{ gap: 8 }}>
                {renaming === name ? (
                  <RenameForm from={name} onDone={async (to) => { setRenaming(null); if (to) await changed(); }} />
                ) : (
                  <h3 style={{ margin: 0 }}><span translate="no">{name}</span> <span className="muted small" style={{ fontWeight: 400 }}>{mine.length} icon{mine.length === 1 ? "" : "s"}</span></h3>
                )}
                <div className="icon-actions">
                  <button type="button" className="btn icon ghost" onClick={() => setRenaming(name)} aria-label={`Rename ${name}`} title="Rename"><Pencil size={16} /></button>
                  <button type="button" className="btn icon ghost danger" onClick={() => setRemoving({ collection: name })} aria-label={`Delete ${name}`} title="Delete the collection"><Trash2 size={16} /></button>
                </div>
              </div>
              <div className="own-icons">
                {mine.map((i) => (
                  <div key={i.id} className={`own-icon${i.active ? "" : " off"}`}>
                    <span className="own-icon-art"><LibraryIcon id={i.id} size={34} /></span>
                    <input className="input" maxLength={48} defaultValue={i.label} aria-label="What the icon shows" translate="no"
                      onBlur={(e) => { const label = e.target.value.trim(); if (label && label !== i.label) void change(i, { label }); else e.target.value = i.label; }}
                      onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }} />
                    <div className="icon-actions">
                      <button type="button" className="btn icon ghost" onClick={() => void change(i, { active: !i.active }, i.active ? "Hidden." : "Offered again.")} aria-label={i.active ? `Hide ${i.label}` : `Offer ${i.label}`} title={i.active ? "Hide" : "Offer"}>
                        {i.active ? <Eye size={16} /> : <EyeOff size={16} />}
                      </button>
                      <button type="button" className="btn icon ghost danger" onClick={() => setRemoving({ icon: i })} aria-label={`Delete ${i.label}`} title="Delete"><Trash2 size={16} /></button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          );
        })}
      </section>
      {removing && (
        <ConfirmDialog title={"icon" in removing ? "Delete this icon?" : "Delete this collection?"} onClose={() => setRemoving(null)} onConfirm={async () => {
          if ("icon" in removing) await del(`/admin/icons/${removing.icon.id}`);
          else await del("/admin/icons/collections", { collection: removing.collection });
          await changed();
          toast("Deleted.", "good");
        }}>
          <p>
            {"icon" in removing ? <><strong translate="no">{removing.icon.label}</strong> leaves the library.</> : <><strong translate="no">{removing.collection}</strong> and all its icons leave the library.</>}
            {" "}Videos already made keep what they show; a clip that is made again is drawn without. To only stop offering an icon, hide it instead.
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}

function RenameForm({ from, onDone }: { from: string; onDone: (to: string | null) => void | Promise<void> }) {
  const toast = useToast();
  const [to, setTo] = useState(from);
  const [busy, setBusy] = useState(false);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    const name = to.trim();
    if (!name || name === from) return void onDone(null);
    setBusy(true);
    try {
      await patch("/admin/icons/collections", { from, to: name });
      await onDone(name);
    } catch (err) {
      toast(errorText(err), "bad");
      setBusy(false);
    }
  };
  return (
    <form className="row" style={{ gap: 8, flex: 1 }} onSubmit={(e) => void save(e)}>
      <input className="input" maxLength={40} required value={to} onChange={(e) => setTo(e.target.value)} aria-label="The collection's name" />
      <button type="submit" className="btn sm primary" disabled={busy}>Save</button>
      <button type="button" className="btn sm" onClick={() => void onDone(null)}>Cancel</button>
    </form>
  );
}
