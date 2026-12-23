import { useCallback, useEffect, useRef, useSyncExternalStore, type ComponentType, type CSSProperties, type ReactNode } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowLeft, Pause, Play, Undo2 } from "lucide-react";
import { onFrame } from "./caption-canvas";
import { clockText, type StoryPlayer } from "./story-model";
import "./phone-editor.css";

// The video editor on a phone: one screen instead of a long page. The button that makes the video stays at the top with
// its price, the preview stays in place while things change under it, the scenes are a strip to swipe, and one tool at a
// time is open in the panel above the toolbar. StoryEditor gives it its parts, the same ones as beside it on a desktop.

const PHONE = "(max-width: 760px)";
const watch = (changed: () => void) => {
  const m = window.matchMedia?.(PHONE);
  m?.addEventListener("change", changed);
  return () => m?.removeEventListener("change", changed);
};
/** Whether the screen is a phone's: the editor takes all of it. */
export const usePhone = () => useSyncExternalStore(watch, () => !!window.matchMedia?.(PHONE).matches, () => false);

/**
 * The editor over its page, as a place of its own in the browser's history (?edit=1): the phone's back gesture closes
 * it, and what was changed stays with the page under it.
 */
export function usePhoneEditor() {
  const phone = usePhone();
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const { state } = useLocation();
  const asked = params.has("edit"), here = !!(state as { editor?: boolean } | null)?.editor;
  const show = useCallback(() => setParams((p) => { const next = new URLSearchParams(p); next.set("edit", "1"); return next; }, { state: { editor: true } }), [setParams]);
  const hide = useCallback(() => {
    if (here) navigate(-1);
    else setParams((p) => { const next = new URLSearchParams(p); next.delete("edit"); return next; }, { replace: true });
  }, [here, navigate, setParams]);
  return { phone, open: phone && asked, show, hide };
}

/** What the page around the editor gives it on a phone. */
export type PhoneFrame = {
  title: string;
  /** Where the arrow leads, and going there. */
  backLabel: string; onBack: () => void;
  /** Puts the changes back, when there are any to put back. */
  onUndo?: () => void;
  /** The button that saves or makes the video, with its price. */
  action: ReactNode;
  /** What stands in the way (no credits left), above the preview. */
  notice?: ReactNode;
  /** More for the Words tool: writing the draft again. */
  words?: ReactNode;
};
export type PhoneTool = { id: string; name: string; icon: ComponentType<{ size?: number }>; panel: ReactNode; /** Kept while another tool is open (it holds choices not made yet). */ keep?: boolean; /** Changes nothing the preview shows: the tool has its place (`all`: and the scenes', being about the whole video). */ over?: "preview" | "all" };
export type StripScene = { start: number; end: number; thumb: string | null; text: string };

/** How much of the screen is left above the keyboard, on the element as --pe-h and --pe-top. */
function useKeyboard(root: { current: HTMLDivElement | null }) {
  useEffect(() => {
    const view = window.visualViewport, el = root.current;
    if (!view || !el) return;
    // The tallest the screen has been at this width: less than that by a keyboard's height means one is open.
    let tallest = view.height, width = view.width;
    const fit = () => {
      if (view.scale > 1.01) return; // pinched, not typed
      if (Math.abs(view.width - width) > 1) { width = view.width; tallest = view.height; }
      tallest = Math.max(tallest, view.height);
      const typing = tallest - view.height > 140;
      el.style.setProperty("--pe-h", `${view.height}px`);
      el.style.setProperty("--pe-top", `${view.offsetTop}px`);
      if (typing !== el.classList.contains("typing")) {
        el.classList.toggle("typing", typing);
        const field = document.activeElement;
        if (typing && field && el.contains(field)) requestAnimationFrame(() => field.scrollIntoView({ block: "nearest" }));
      }
    };
    fit();
    view.addEventListener("resize", fit);
    view.addEventListener("scroll", fit);
    return () => { view.removeEventListener("resize", fit); view.removeEventListener("scroll", fit); };
  }, [root]);
}

export function PhoneEditor({ frame, preview, scenes, selected, onSelect, player, tools, tool, onTool }: {
  frame: PhoneFrame; preview: ReactNode; scenes: StripScene[]; selected: number; onSelect: (scene: number) => void;
  player: StoryPlayer; tools: PhoneTool[]; tool: string; onTool: (id: string) => void;
}) {
  const root = useRef<HTMLDivElement>(null), strip = useRef<HTMLDivElement>(null), panel = useRef<HTMLDivElement>(null), bar = useRef<HTMLDivElement>(null), time = useRef<HTMLSpanElement>(null);
  const open = tools.find((t) => t.id === tool) ?? tools[0];
  useKeyboard(root);
  useEffect(() => root.current?.focus({ preventScroll: true }), []);
  // Another scene or tool starts at the top of its panel, and is brought into sight in its row.
  useEffect(() => { panel.current?.scrollTo({ top: 0 }); }, [selected, open.id]);
  useEffect(() => reveal(strip.current, selected), [selected]);
  useEffect(() => reveal(bar.current, tools.findIndex((t) => t.id === open.id)), [open.id]); // eslint-disable-line react-hooks/exhaustive-deps -- when another tool opens
  // A preview that is out of sight doesn't talk on.
  const { pause } = player, hidden = !!open.over;
  useEffect(() => { if (hidden) pause(); }, [hidden]); // eslint-disable-line react-hooks/exhaustive-deps -- when it goes out of sight
  // The clock, and how far each scene has played, follow the voice on every frame.
  const { now, duration, playing, toggle } = player;
  useEffect(() => onFrame(() => {
    const t = now();
    if (time.current) time.current.textContent = `${clockText(t)} / ${clockText(duration)}`;
    strip.current?.querySelectorAll<HTMLElement>(".pe-played").forEach((el, i) => {
      const s = scenes[i];
      if (s) el.style.transform = `scaleX(${Math.min(1, Math.max(0, (t - s.start) / Math.max(0.1, s.end - s.start)))})`;
    });
  }), [now, duration, scenes]);
  return (
    <div className={`phone-editor${open.over ? ` over-${open.over}` : ""}`} ref={root} tabIndex={-1}>
      <header className="pe-top">
        <button type="button" className="btn icon ghost" onClick={frame.onBack} aria-label={frame.backLabel} title={frame.backLabel}><ArrowLeft size={22} aria-hidden="true" /></button>
        <h1>{frame.title}</h1>
        {frame.onUndo && <button type="button" className="btn icon ghost" onClick={frame.onUndo} aria-label="Undo changes" title="Undo changes"><Undo2 size={20} aria-hidden="true" /></button>}
        {frame.action}
      </header>
      {frame.notice && <div className="pe-notice">{frame.notice}</div>}
      <div className="pe-view">
        {preview}
        <div className="pe-clock">
          <button type="button" className="btn icon" onClick={toggle} aria-label={playing ? "Pause" : "Play"}>{playing ? <Pause size={20} aria-hidden="true" /> : <Play size={20} aria-hidden="true" />}</button>
          <span ref={time} aria-live="off">0:00.0 / {clockText(duration)}</span>
        </div>
      </div>
      <div className="pe-strip" ref={strip} role="group" aria-label="Scenes">
        {scenes.map((s, i) => (
          <button key={i} type="button" aria-pressed={i === selected} aria-label={`Scene ${i + 1}, ${(s.end - s.start).toFixed(1)} s`} onClick={() => onSelect(i)}
            className={s.thumb ? "" : "bare"} style={s.thumb ? { backgroundImage: `url("${s.thumb}")` } as CSSProperties : undefined}>
            {!s.thumb && <span className="pe-said" translate="no">{s.text}</span>}
            <span className="pe-n">{i + 1}</span>
            <span className="pe-len">{(s.end - s.start).toFixed(1)} s</span>
            <span className="pe-played" aria-hidden="true" />
          </button>
        ))}
      </div>
      <div className="pe-panel" ref={panel} role="region" aria-label={open.name}>
        {tools.map((t) => (t.id === open.id || t.keep) && <div key={t.id} hidden={t.id !== open.id} className="pe-tool">{t.panel}</div>)}
      </div>
      <div className="pe-tools" ref={bar} role="group" aria-label="What to change">
        {tools.map((t) => {
          const Icon = t.icon;
          return <button key={t.id} type="button" aria-pressed={t.id === open.id} onClick={() => onTool(t.id)}><Icon size={21} aria-hidden="true" /><span>{t.name}</span></button>;
        })}
      </div>
    </div>
  );
}
/** Scrolls a row sideways until its button `i` is in sight, with a part of the next one. */
function reveal(row: HTMLElement | null, i: number) {
  const el = row?.children[i] as HTMLElement | undefined;
  if (!row || !el) return;
  const left = el.offsetLeft - row.offsetLeft, edge = 40;
  if (left - edge < row.scrollLeft) row.scrollTo({ left: left - edge, behavior: "smooth" });
  else if (left + el.offsetWidth + edge > row.scrollLeft + row.clientWidth) row.scrollTo({ left: left + el.offsetWidth + edge - row.clientWidth, behavior: "smooth" });
}
