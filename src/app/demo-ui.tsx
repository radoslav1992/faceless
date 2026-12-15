import { useState } from "react";
import { ArrowDown, ArrowUp, Image as ImageIcon, Plus, RefreshCw, Trash2 } from "lucide-react";
import { fileUrl } from "../lib";
import { Switch } from "../ui";
import { MediaPicker } from "./pickers";
import { EditorSection } from "./CaptionPickers";
import { demoRecorded, type StorySpec } from "../../shared/formats";
import {
  DEMO_CARD_COLOR, DEMO_MAX_STEPS, demoCardScenes, demoStepKinds, demoStepNames, demoStepProblem, demoStepsSeconds, demoUrlProblem, newDemoStep, type DemoCard, type DemoCards, type DemoStep, type DemoStepKind, type DemoTarget,
} from "../../shared/demo";

// A product demo in the editor (shared/demo.ts): the steps done on the page while a scene's words are said, and the
// app the whole video is recorded on.

/** What a step points at: the words a person reads on the page, or a CSS selector. */
function TargetField({ target, onChange, optional, hint }: { target: DemoTarget; onChange: (t: DemoTarget) => void; optional?: boolean; hint?: string }) {
  return (
    <div className="field">
      <span className="row demo-target" style={{ gap: 6 }}>
        <select className="select demo-by" aria-label="How the step finds it" value={target.by} onChange={(e) => onChange({ ...target, by: e.target.value as DemoTarget["by"] })}>
          <option value="text">Words on the page</option>
          <option value="css">CSS selector</option>
        </select>
        <input className="input grow" maxLength={200} value={target.value} translate="no" aria-label="What the step points at"
          placeholder={target.by === "text" ? (optional ? "Add task (optional)" : "Add task") : "#signup button"} onChange={(e) => onChange({ ...target, value: e.target.value })} />
      </span>
      {hint && <span className="hint">{hint}</span>}
    </div>
  );
}

function StepFields({ step, onChange }: { step: DemoStep; onChange: (s: DemoStep) => void }) {
  const none: DemoTarget = { by: "text", value: "" };
  switch (step.do) {
    case "goto":
      return <input className="input" maxLength={500} value={step.url} translate="no" placeholder="/pricing" aria-label="The page to open" onChange={(e) => onChange({ ...step, url: e.target.value })} />;
    case "click":
      return <TargetField target={step.target} onChange={(target) => onChange({ ...step, target })} hint="The words on the button, link or field, as you read them on the page." />;
    case "type":
      return (
        <>
          <TargetField optional target={step.target ?? none} onChange={(target) => onChange({ ...step, target })} hint="The field to type into. Leave empty to type where the last click was." />
          <input className="input" maxLength={300} value={step.text} translate="no" placeholder="Call the plumber" aria-label="What is typed" onChange={(e) => onChange({ ...step, text: e.target.value })} />
          <label className="row small" style={{ gap: 8 }}><input type="checkbox" checked={step.enter} onChange={(e) => onChange({ ...step, enter: e.target.checked })} /> <span>Press Enter after it</span></label>
          <span className="hint">Everyone who watches the video sees what is typed: never a real password.</span>
        </>
      );
    case "highlight":
      return <TargetField target={step.target} onChange={(target) => onChange({ ...step, target })} hint="A box is drawn around it for a moment." />;
    case "zoom":
      return (
        <>
          <TargetField optional target={step.target ?? none} onChange={(target) => onChange({ ...step, target })} hint="The camera moves in on it. Leave empty to move back out to the whole page." />
          {!!step.target?.value.trim() && (
            <label className="field"><span className="small">How close</span>
              <select className="select" value={step.scale} onChange={(e) => onChange({ ...step, scale: Number(e.target.value) })}>
                {[1.3, 1.6, 2, 2.5].map((n) => <option key={n} value={n}>{`${n}×`}</option>)}
              </select>
            </label>
          )}
        </>
      );
    case "scroll":
      return (
        <>
          <TargetField optional target={step.target ?? none} onChange={(target) => onChange({ ...step, target })} hint="The page scrolls until it is in view. Leave empty to scroll by a distance." />
          {!step.target?.value.trim() && (
            <label className="field"><span className="small">Distance in pixels (down; negative for up)</span>
              <input className="input" type="number" min={-20000} max={20000} step={50} value={step.y} onChange={(e) => onChange({ ...step, y: Math.round(Number(e.target.value) || 0) })} />
            </label>
          )}
        </>
      );
    case "wait":
      return (
        <label className="field"><span className="small">Seconds</span>
          <input className="input" type="number" min={0.1} max={20} step={0.1} value={step.seconds} onChange={(e) => onChange({ ...step, seconds: Math.min(20, Math.max(0.1, Number(e.target.value) || 0.1)) })} />
        </label>
      );
  }
}

/**
 * The steps of one scene, in the order they are done from the moment its words start. `seconds`: how long the scene
 * lasts on the voice's clock, which the steps should fit in.
 */
export function DemoSteps({ url, steps, seconds, index, onChange }: { url: string; steps: DemoStep[]; seconds: number; index: number; onChange: (steps: DemoStep[]) => void }) {
  const set = (k: number, s: DemoStep) => onChange(steps.map((x, i) => (i === k ? s : x)));
  const move = (k: number, by: number) => { const next = [...steps]; [next[k], next[k + by]] = [next[k + by], next[k]]; onChange(next); };
  const takes = demoStepsSeconds(steps);
  return (
    <div className="stack demo-steps" style={{ gap: 10 }}>
      <span className="small strong-label">On the page during scene {index + 1}</span>
      {!steps.length && <p className="muted small">Nothing is done: the page is shown as the scene before left it.</p>}
      {steps.map((s, k) => {
        const problem = demoStepProblem(s, url);
        return (
          <div key={k} className="demo-step stack" style={{ gap: 6 }}>
            <div className="row between">
              <strong className="small">{k + 1}. {demoStepNames[s.do]}</strong>
              <span className="row" style={{ gap: 4 }}>
                <button type="button" className="btn sm ghost icon" disabled={k === 0} aria-label={`Move step ${k + 1} up`} onClick={() => move(k, -1)}><ArrowUp size={14} aria-hidden="true" /></button>
                <button type="button" className="btn sm ghost icon" disabled={k === steps.length - 1} aria-label={`Move step ${k + 1} down`} onClick={() => move(k, 1)}><ArrowDown size={14} aria-hidden="true" /></button>
                <button type="button" className="btn sm ghost danger icon" aria-label={`Remove step ${k + 1}`} onClick={() => onChange(steps.filter((_, i) => i !== k))}><Trash2 size={14} aria-hidden="true" /></button>
              </span>
            </div>
            <StepFields step={s} onChange={(next) => set(k, next)} />
            {problem && <span className="hint bad">{problem}</span>}
          </div>
        );
      })}
      <label className="field"><span className="small"><Plus size={13} aria-hidden="true" /> Add a step</span>
        <select className="select" value="" disabled={steps.length >= DEMO_MAX_STEPS} onChange={(e) => { if (e.target.value) onChange([...steps, newDemoStep(e.target.value as DemoStepKind)]); }}>
          <option value="">Choose what happens…</option>
          {demoStepKinds.map((kind) => <option key={kind} value={kind}>{demoStepNames[kind]}</option>)}
        </select>
      </label>
      {steps.length > 0 && takes > seconds + 0.5 && (
        <p className="notice warn small">
          These steps take about {takes.toFixed(1)} s and the scene's words about {seconds.toFixed(1)} s: the picture would trail the voice. Give the scene more words, or move a step to the next scene.
        </p>
      )}
    </div>
  );
}

/** The app a demo is recorded on, and making its recording again. */
export function DemoSection({ spec, onChange }: { spec: StorySpec; onChange: (spec: StorySpec) => void }) {
  const demo = spec.demo!;
  const problem = demoUrlProblem(demo.url);
  const recorded = demoRecorded(spec);
  return (
    <EditorSection title="The app" hint="Recorded in a real browser at a phone's width (540 pixels), from this page on, while the voice is said. The recording is free."
      action={recorded ? <button type="button" className="btn sm" onClick={() => onChange({ ...spec, demo: { url: demo.url } })}><RefreshCw size={14} aria-hidden="true" /> Record again</button> : undefined}>
      <label className="field"><span className="small">Address of the first page</span>
        <input className="input" type="url" inputMode="url" maxLength={500} value={demo.url} translate="no" placeholder="https://your-app.com/demo" onChange={(e) => onChange({ ...spec, demo: { ...demo, url: e.target.value } })} />
        {problem ? <span className="hint bad">{problem}</span>
          : <span className="hint">A public page that needs no sign-in, with data that is the same on every visit: each recording does the steps again. Record only a site of your own.</span>}
      </label>
      <p className="muted small">{recorded ? "The recording is made. New words or steps record it again when you save, at no charge." : "The app is recorded when the video is made, after the voice."}</p>
      <DemoCardsFields spec={spec} onChange={onChange} />
    </EditorSection>
  );
}

/** One title card's words. */
function CardFields({ name, card, placeholder, onChange }: { name: string; card: DemoCard; placeholder: [string, string]; onChange: (card: DemoCard) => void }) {
  return (
    <div className="row wrap" style={{ gap: 10 }}>
      <label className="field grow"><span className="small">{name}: title</span>
        <input className="input" maxLength={100} value={card.title} placeholder={placeholder[0]} onChange={(e) => onChange({ ...card, title: e.target.value })} />
      </label>
      <label className="field grow"><span className="small">Line under it <span className="muted">(optional)</span></span>
        <input className="input" maxLength={160} value={card.line} placeholder={placeholder[1]} onChange={(e) => onChange({ ...card, line: e.target.value })} />
      </label>
    </div>
  );
}
/**
 * A demo's title cards (shared/demo.ts): the intro over the first scene and the outro over the last, on one colour
 * under one logo: the site's own icon when the demo was written for the owner, or a picture they choose.
 */
function DemoCardsFields({ spec, onChange }: { spec: StorySpec; onChange: (spec: StorySpec) => void }) {
  const demo = spec.demo!, cards: DemoCards = demo.cards ?? { color: DEMO_CARD_COLOR };
  const [picking, setPicking] = useState(false);
  const set = (next: DemoCards) => onChange({ ...spec, demo: { ...demo, cards: next.intro || next.outro || next.logo ? next : undefined } });
  const host = (() => { try { return new URL(demo.url).hostname.replace(/^www\./, ""); } catch { return ""; } })();
  const shown = demoCardScenes(cards, spec.scenes.length);
  const toggle = (which: "intro" | "outro", on: boolean) => {
    const { [which]: _gone, ...rest } = cards;
    set(on ? { ...cards, [which]: which === "intro" ? { title: spec.title || "See how it works", line: "" } : { title: "Try it yourself", line: host } } : rest);
  };
  return (
    <div className="stack demo-cards" style={{ gap: 10 }}>
      <span className="small strong-label">Title cards</span>
      <span className="row" style={{ gap: 10 }}><Switch checked={!!cards.intro} onChange={(on) => toggle("intro", on)} label="Intro card" /><span className="small">Intro card, over the first scene's words</span></span>
      {cards.intro && <CardFields name="Intro" card={cards.intro} placeholder={["Add a task in Tiny Tasks", "In 30 seconds"]} onChange={(intro) => set({ ...cards, intro })} />}
      <span className="row" style={{ gap: 10 }}><Switch checked={!!cards.outro} onChange={(on) => toggle("outro", on)} label="Outro card" /><span className="small">Outro card, over the last scene's words</span></span>
      {cards.outro && <CardFields name="Outro" card={cards.outro} placeholder={["Try it free", host || "your-app.com"]} onChange={(outro) => set({ ...cards, outro })} />}
      {(cards.intro || cards.outro) && (
        <>
          <div className="row wrap" style={{ gap: 12, alignItems: "center" }}>
            {cards.logo
              ? <img className="demo-logo" src={fileUrl(cards.logo)} alt="The logo on the cards" />
              : <span className="demo-logo none" aria-hidden="true"><ImageIcon size={18} /></span>}
            <button type="button" className="btn sm" onClick={() => setPicking(true)}>{cards.logo ? "Change logo" : "Add your logo"}</button>
            {cards.logo && <button type="button" className="btn sm ghost" onClick={() => { const { logo: _logo, ...rest } = cards; set(rest); }}>No logo</button>}
            <label className="row small" style={{ gap: 8, alignItems: "center" }}><span>Colour</span>
              <input type="color" value={cards.color} aria-label="The cards' colour" onChange={(e) => set({ ...cards, color: e.target.value })} />
            </label>
          </div>
          <span className="hint">
            {cards.logo ? "The logo is the one we found on your site, or the one you chose." : "We found no logo on your site: add yours (PNG, JPG or WebP, under 1.5 MB), or leave the cards without one."}
            {" "}A card covers the app while its scene's words are said, so those scenes do no steps.
            {(!!cards.intro !== shown.intro || !!cards.outro !== shown.outro) && " With this few scenes there is no room for it: a scene between the cards has to show the app."}
          </span>
        </>
      )}
      {picking && <MediaPicker type="image" title="Choose your logo" allowUpload onClose={() => setPicking(false)} onPick={(a) => { set({ ...cards, logo: a.id }); setPicking(false); }} />}
    </div>
  );
}
