import { ArrowDown, ArrowUp, Plus, RefreshCw, Trash2 } from "lucide-react";
import { EditorSection } from "./CaptionPickers";
import { demoRecorded, type StorySpec } from "../../shared/formats";
import {
  DEMO_MAX_STEPS, demoStepKinds, demoStepNames, demoStepProblem, demoStepsSeconds, demoUrlProblem, newDemoStep, type DemoStep, type DemoStepKind, type DemoTarget,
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
    </EditorSection>
  );
}
