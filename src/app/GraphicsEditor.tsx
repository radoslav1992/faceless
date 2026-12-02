import { useState } from "react";
import { Sparkles, Trash2 } from "lucide-react";
import { errorText, post } from "../lib";
import { Switch, useToast } from "../ui";
import { EditorSection } from "./CaptionPickers";
import { IconPicker } from "./IconPicker";
import type { HighlightSpec } from "../../shared/formats";
import { graphicKinds, graphicPositions, graphicsSchema, graphicStyleInfo, graphicStyles, type Graphic, type GraphicPosition, type Graphics, type GraphicStyle } from "../../shared/graphics";

/** "0:07" */
const clock = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, "0")}`;

/** Asks for graphics planned from what is said in seconds `start` to `end` of the owner's video (free). */
export const planGraphics = (assetId: string, start: number, end: number, again = false) =>
  post<{ graphics: Graphics }>(`/highlights/sources/${assetId}/graphics`, { start, end, again }).then((r) => r.graphics);
const positionNames: Record<GraphicPosition, string> = { low: "Lower third", top: "Top" };

/** The four styles to choose from, each with what it is; `suggested` marks the one planned for the talk. */
export function GraphicStylePicker({ value, onChange, suggested }: { value: GraphicStyle; onChange: (style: GraphicStyle) => void; suggested?: GraphicStyle | null }) {
  return (
    <div className="choice-grid graphic-styles" role="group" aria-label="Style of the graphics">
      {graphicStyles.map((s) => (
        <button key={s} type="button" className="choice" aria-pressed={value === s} onClick={() => onChange(s)}>
          <strong>{graphicStyleInfo[s].name}{suggested === s && <span className="chip green" style={{ marginLeft: 6 }}>Suggested</span>}</strong>
          <small>{graphicStyleInfo[s].note}</small>
        </button>
      ))}
    </div>
  );
}

/**
 * A clip's explainer graphics (shared/graphics.ts): planned from what is said, then the owner's to change — the
 * colour, each graphic's words, whether it fills the screen, or none of it. When they are shown stays where it was
 * planned: at the words they belong to.
 */
export function GraphicsSection({ spec, onChange }: { spec: HighlightSpec; onChange: (spec: HighlightSpec) => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const graphics = spec.graphics;
  // The style the plan suggested for this talk (known after planning here).
  const [suggested, setSuggested] = useState<GraphicStyle | null>(null);
  const setItems = (items: Graphic[]) => onChange({ ...spec, graphics: { ...(graphics ?? graphicsSchema.parse({})), items } });
  const patch = (i: number, change: Partial<Graphic>) => setItems(graphics!.items.map((g, n) => (n === i ? { ...g, ...change } as Graphic : g)));
  const plan = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const planned = await planGraphics(spec.source.assetId, spec.source.start, spec.source.end, !!graphics);
      setSuggested(planned.style);
      // The owner's colour and place stay; the title card is the hook on screen, so the plain hook title gives way.
      onChange({ ...spec, graphics: { ...planned, color: graphics?.color ?? planned.color, position: graphics?.position ?? planned.position }, ...(planned.items.some((g) => g.kind === "title") && { headline: null }) });
      if (!planned.items.length) toast("Nothing in this part called for a graphic.", "info");
    } catch (e) {
      toast(errorText(e), "bad");
    } finally {
      setBusy(false);
    }
  };
  return (
    <EditorSection title="Graphics" hint="A title card, labels on numbered points, lists and key terms over the talk, each shown where it is said."
      action={<Switch checked={!!graphics} onChange={(on) => (on ? void plan() : onChange({ ...spec, graphics: null }))} label="Graphics" />}>
      {busy && !graphics && <p className="row small" role="status"><span className="spinner" aria-hidden="true" /> Reading what is said and planning the graphics…</p>}
      {graphics && (
        <div className="stack" style={{ gap: 12 }}>
          <div className="row wrap" style={{ gap: 12, alignItems: "center" }}>
            <label className="row small" style={{ gap: 8, alignItems: "center" }}>Colour
              <input type="color" value={graphics.color} onChange={(e) => onChange({ ...spec, graphics: { ...graphics, color: e.target.value } })} aria-label="The graphics' colour" />
            </label>
            <button type="button" className="btn sm" disabled={busy} onClick={() => void plan()}>
              {busy ? <span className="spinner" aria-hidden="true" /> : <Sparkles size={14} aria-hidden="true" />} Plan again
            </button>
          </div>
          <GraphicStylePicker value={graphics.style} suggested={suggested} onChange={(style) => onChange({ ...spec, graphics: { ...graphics, style } })} />
          <div className="row between small" style={{ gap: 12 }}>
            <span>Beside the speaker <span className="muted">(the lower third stays clear of the face)</span></span>
            <div className="seg small-seg" role="group" aria-label="Where the graphics beside the speaker sit">
              {graphicPositions.map((p) => <button key={p} type="button" aria-pressed={graphics.position === p} onClick={() => onChange({ ...spec, graphics: { ...graphics, position: p } })}>{positionNames[p]}</button>)}
            </div>
          </div>
          {!graphics.items.length && <p className="muted small">No graphics in this clip. Plan them again after changing the moment.</p>}
          {graphics.items.map((g, i) => (
            <div key={i} className="graphic-row stack" style={{ gap: 8 }}>
              <div className="row between" style={{ gap: 8 }}>
                <span className="small"><strong>{graphicKinds[g.kind]}</strong> <span className="muted">{clock(g.start - spec.source.start)}–{clock(g.end - spec.source.start)}</span></span>
                <button type="button" className="btn ghost sm danger" onClick={() => setItems(graphics.items.filter((_, n) => n !== i))} aria-label="Remove this graphic"><Trash2 size={14} aria-hidden="true" /></button>
              </div>
              {g.kind === "title" && (
                <>
                  <div className="row" style={{ gap: 8 }}>
                    <IconPicker value={g.icon} onChange={(icon) => patch(i, { icon })} />
                    <input className="input" maxLength={80} value={g.text} aria-label="Title" onChange={(e) => patch(i, { text: e.target.value })} />
                  </div>
                  <input className="input" maxLength={60} value={g.accent} aria-label="The words in the accent colour" placeholder="Words in the accent colour" onChange={(e) => patch(i, { accent: e.target.value })} />
                </>
              )}
              {g.kind === "step" && (
                <div className="row" style={{ gap: 8 }}>
                  <input className="input" style={{ width: 70 }} type="number" min={1} max={9} value={g.n} aria-label="Number" onChange={(e) => patch(i, { n: Math.min(9, Math.max(1, Math.round(Number(e.target.value)) || 1)) })} />
                  <input className="input" maxLength={24} value={g.label} aria-label="Label" placeholder="Step" onChange={(e) => patch(i, { label: e.target.value })} />
                </div>
              )}
              {g.kind === "list" && (
                <>
                  <div className="row" style={{ gap: 8 }}>
                    <IconPicker value={g.icon} onChange={(icon) => patch(i, { icon })} />
                    <input className="input" maxLength={28} value={g.heading} aria-label="Heading" onChange={(e) => patch(i, { heading: e.target.value })} />
                  </div>
                  {g.items.map((item, n) => (
                    <div key={n} className="row" style={{ gap: 8 }}>
                      <IconPicker value={item.icon} onChange={(icon) => patch(i, { items: g.items.map((x, k) => (k === n ? { ...x, icon } : x)) })} />
                      <input className="input" maxLength={36} value={item.text} aria-label={`Item ${n + 1}`}
                        onChange={(e) => patch(i, { items: g.items.map((x, k) => (k === n ? { ...x, text: e.target.value } : x)) })} />
                    </div>
                  ))}
                </>
              )}
              {g.kind === "term" && (
                <>
                  <div className="row" style={{ gap: 8 }}>
                    <IconPicker value={g.icon} onChange={(icon) => patch(i, { icon })} />
                    <input className="input" maxLength={24} value={g.text} aria-label="Term" onChange={(e) => patch(i, { text: e.target.value })} />
                  </div>
                  <input className="input" maxLength={48} value={g.note} aria-label="Note under it" placeholder="A line under it" onChange={(e) => patch(i, { note: e.target.value })} />
                </>
              )}
              {(g.kind === "list" || g.kind === "term") && (
                <div className="row between small"><span>Full screen <span className="muted">(over the footage in the colour)</span></span>
                  <Switch checked={g.full} onChange={(full) => patch(i, { full })} label="Full screen" />
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </EditorSection>
  );
}
