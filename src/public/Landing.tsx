import { t as say } from "../../shared/i18n";
import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { homeFaq } from "../../shared/faq";
import { ArrowRight, Brush, Coins, Mic, Plus, RefreshCw, Scissors, ShieldCheck, Volume2, VolumeX } from "lucide-react";
import { useAuth } from "../lib";
import { SamplePhone, reel } from "./Phone";
import { PlanCards } from "./Pricing";
// Styles still being tested (administrators only) are not shown here.
import { openCategories as categories, openTemplateIds as templateIds, templates, type CategoryId, type TemplateId } from "../../shared/templates";
import { PRODUCT } from "../../shared/brand";
import { SECONDS_PER_CREDIT } from "../../shared/credits";
import { plans } from "../../shared/plans";
import type { StoryStyle } from "../../shared/styles";
import { StyleArt } from "../art";
import { useExamples, type Example } from "../examples";
import { useMedia } from "../media";

// The home page: real videos, their styles, how it works, what every video comes with, a video to try right here, plans
// and questions. Every word and picture on it is ours; it shows
// real videos made with the styles (Admin → Examples) or drawn samples (and a drawing of the dashboard), never invented
// results, users or reviews.

/** A draft started on the home page, picked up by Create after sign-up. */
export const DEMO_DRAFT = "hss-demo-draft";
const backdrops = [
  { id: "bd-aurora", name: "Aurora" },
  { id: "bd-city", name: "Neon city" },
  { id: "bd-ocean", name: "Ocean" },
  { id: "bd-paper", name: "Notebook" },
];
const colors = [
  { id: "#ffffff", name: "White" },
  { id: "#ffe14d", name: "Yellow" },
  { id: "#b8f53a", name: "Lime" },
  { id: "#7fd8ff", name: "Blue" },
];

/** Try it: a storytime video (a title card, then the story over a background) previewed live, made after sign-up. */
function Demo() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [backdrop, setBackdrop] = useState(backdrops[0].id);
  const [color, setColor] = useState(colors[0].id);
  const [title, setTitle] = useState(() => say("What decision quietly changed your life?"));
  const [story, setStory] = useState(() => say("I almost said no to a free trip with strangers. I went anyway. On the second night, a stranger at the campfire asked what I'd do if money didn't matter. I answered without thinking. A year later, that answer was my job."));
  const caption = useMemo(() => story.split(/\s+/).slice(0, 60).join(" "), [story]);
  const start = () => {
    try { localStorage.setItem(DEMO_DRAFT, JSON.stringify({ template: "storytime", title, script: story, color, at: Date.now() })); } catch { /* storage unavailable */ }
    const next = "/app/create?template=storytime&draft=demo";
    navigate(user ? next : `/register?next=${encodeURIComponent(next)}`);
  };
  return (
    <div className="demo">
      <SamplePhone backdrop={backdrop} title={title} caption={caption} kind="backdrop" color={color} label="Live preview of your storytime video" />
      <div className="demo-fields">
        <div className="field">
          <span>Background</span>
          <div className="backdrops" role="radiogroup" aria-label="Background">
            {backdrops.map((b) => (
              <button key={b.id} type="button" role="radio" aria-checked={backdrop === b.id} className="backdrop-tile" onClick={() => setBackdrop(b.id)}>
                <div className={`backdrop ${b.id}`} style={{ position: "absolute", inset: 0 }} />
                <span>{b.name}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="field">
          <span>Subtitle colour</span>
          <div className="swatches" role="radiogroup" aria-label="Subtitle colour">
            {colors.map((c) => (
              <button key={c.id} type="button" role="radio" aria-checked={color === c.id} aria-label={c.name} className="swatch" style={{ background: c.id }} onClick={() => setColor(c.id)} />
            ))}
          </div>
        </div>
        <label className="field"><span>Title question</span>
          <input className="input" maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className="field"><span>Your story <span className="muted small">(or leave it to the AI later)</span></span>
          <textarea className="textarea" rows={5} maxLength={1500} value={story} onChange={(e) => setStory(e.target.value)} />
        </label>
        <div className="row wrap" style={{ justifyContent: "space-between" }}>
          <p className="muted small">The real video gets a natural AI voice, word-by-word subtitles and a looping background clip.</p>
          <button type="button" className="btn primary big" onClick={start}>Create this video <ArrowRight size={18} aria-hidden="true" /></button>
        </div>
      </div>
    </div>
  );
}

/** The styles with the popular ones in front (what a shortened gallery and the hero show first). */
const popularFirst = [...templateIds].sort((a, b) => Number("popular" in templates[b] && templates[b].popular) - Number("popular" in templates[a] && templates[a].popular));
/**
 * The gallery of faceless styles: filter by category, open one in Create (sign-up first). With `first`, it opens
 * with that many styles, the popular ones in front (half as many on a phone), and a button shows the rest.
 */
export function StyleGallery({ to, first }: { to: (id: string) => string; first?: number }) {
  const examples = useExamples();
  const [category, setCategory] = useState<CategoryId | "all">("all");
  const [all, setAll] = useState(false);
  // A category is short enough to show whole.
  const short = !!first && !all && category === "all" && templateIds.length > first;
  const shown = short ? popularFirst.slice(0, first) : templateIds.filter((id) => category === "all" || templates[id].category === category);
  return (
    <div className="stack" style={{ gap: 22 }}>
      <div className="filters" role="group" aria-label="Filter styles">
        <button type="button" className="filter" aria-pressed={category === "all"} onClick={() => setCategory("all")}>All <span className="count">{templateIds.length}</span></button>
        {categories.map((c) => {
          const n = templateIds.filter((id) => templates[id].category === c.id).length;
          return <button key={c.id} type="button" className="filter" aria-pressed={category === c.id} onClick={() => setCategory(c.id)}>{c.name} <span className="count">{n}</span></button>;
        })}
      </div>
      <div className={`gallery${short ? " short" : ""}`}>
        {shown.map((id) => {
          const t = templates[id];
          return (
            <Link key={id} to={to(id)} className="style-card">
              <div style={{ position: "relative" }}>
                {"popular" in t && t.popular && <span className="badge-popular">POPULAR</span>}
                <SamplePhone style={t.style} kind={t.kind} title={t.kind === "pov" ? `POV: ${t.examples[0]}` : t.kind === "mashup" ? "Toastero Froggarino" : t.examples[0]}
                  caption={t.short} backdrop={t.kind === "backdrop" ? "bd-city" : undefined} example={examples[id]} />
              </div>
              <strong>{t.name}</strong>
              <small>{t.short}</small>
            </Link>
          );
        })}
      </div>
      {short && <div className="center-row"><button type="button" className="btn" onClick={() => setAll(true)}>{`Show all ${templateIds.length} styles`}</button></div>}
      {/* Only where a drawing stands in for a video. */}
      {shown.some((id) => !examples[id]) && <p className="sample-note">Drawn samples. Your videos are written and drawn fresh for your topic.</p>}
    </div>
  );
}

export function Faq({ items }: { items: [string, string][] }) {
  return (
    <div className="faq">
      {items.map(([q, a]) => (
        <details key={q}>
          <summary>{q}<Plus size={20} aria-hidden="true" /></summary>
          <div className="answer"><p>{a}</p></div>
        </details>
      ))}
    </div>
  );
}

/** A drawing of the app: a week of videos, made, ready and scheduled. Covers of real examples, else drawn samples. */
const mockTiles: { style: StoryStyle; status: string; tone: "done" | "next" | "wait" }[] = [
  { style: "dark", status: "Made", tone: "done" },
  { style: "anime", status: "Made", tone: "done" },
  { style: "cinematic", status: "Ready", tone: "next" },
  { style: "watercolor", status: "Thu 18:00", tone: "wait" },
  { style: "oil", status: "Fri 18:00", tone: "wait" },
  { style: "clay", status: "Sat 12:00", tone: "wait" },
  { style: "comic", status: "Sun 12:00", tone: "wait" },
  { style: "neon", status: "Mon 18:00", tone: "wait" },
];
function AppMock({ covers }: { covers: string[] }) {
  return (
    <div className="app-mock" role="img" aria-label={`A drawing of the ${PRODUCT.name} dashboard: this week's videos, made, ready and scheduled`}>
      <div className="am-bar" aria-hidden="true"><span /><span /><span /><em>hookstreak.app/app/series</em></div>
      <div className="am-body" aria-hidden="true">
        <div className="am-head">
          <strong>This week</strong>
          <span className="am-chip">Autopilot on</span>
        </div>
        <div className="am-grid">
          {mockTiles.map((t, i) => (
            <div key={i} className="am-tile">
              {covers.length >= mockTiles.length ? <img src={covers[i]} alt="" loading="lazy" decoding="async" /> : <StyleArt style={t.style} />}
              <span className={`am-status ${t.tone}`}>{t.status}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// What every video comes with, and what happens when something isn't right: the complaints people have about faceless
// video makers (paying for the AI's mistakes, stock footage that doesn't fit, no way to change one scene, prices nobody
// can read, videos posted unseen) and what this one does instead. Every line is something the product does: change it
// here when the product changes.
const promises: [typeof Mic, string, string][] = [
  [Brush, "A picture for every sentence", "Drawn for your words, in one style from start to finish. No stock clips your viewers have seen a hundred times."],
  [Mic, "A voice people listen to", "Narrators that sound human, or your own recording. The subtitles follow it word by word, key words in colour."],
  [Scissors, "Fix one scene, not the whole video", "Change a single scene's words or picture and only that scene is made again. The rest of your video stays as it is."],
  [RefreshCw, "The AI's mistakes are on us", "A hand with six fingers? Make that scene again: a scene's first redo is free, for up to three scenes of a video. A video that fails gives its credits back by itself."],
  [Coins, "The price before you pay", "Drafts are free, and you see what a video costs before anything is made. Credits you don't use roll over to the next month."],
  [ShieldCheck, "You approve what goes out", "A new series waits for your OK before each episode posts, and uploads are marked as AI-made where the networks ask for it."],
];

/** The styles with a real example, the popular ones first: the hero shows five (drawn samples until there are three). */
const HERO = 5;
const withExample = (examples: Record<string, Example>) => popularFirst.filter((id) => examples[id]);
/** The trial's credits, and the 30-second videos they make (two credits each). */
const trial = plans.find((p) => p.id === "free")!.credits;

export function Landing() {
  const { user } = useAuth();
  const examples = useExamples();
  const real = withExample(examples), shown = real.length >= 3 ? real.slice(0, HERO) : null;
  // On a wide screen the hero is one large player, as in a feed: the covers beside it choose what it plays.
  // (Only the one on screen is there: a video plays its sound once.)
  const wide = useMedia("(min-width: 901px)");
  const [chosen, setChosen] = useState<TemplateId | null>(null);
  const large = shown && (chosen && shown.includes(chosen) ? chosen : shown[0]);
  // The video that plays with its sound (a tap turns it on, another one off): faceless videos sell on the voice.
  const [sounding, setSounding] = useState<string | null>(null);
  const playing = (id: TemplateId) => (
    <SamplePhone key={id} caption="" title={templates[id].name} label={`Example: ${templates[id].name}`} example={examples[id]} autoplay sound={sounding === id}>
      <button type="button" className="ph-sound" aria-pressed={sounding === id} aria-label={sounding === id ? `Mute ${templates[id].name}` : `Play ${templates[id].name} with sound`}
        onClick={() => setSounding(sounding === id ? null : id)}>
        {sounding === id ? <Volume2 size={16} aria-hidden="true" /> : <VolumeX size={16} aria-hidden="true" />}
      </button>
    </SamplePhone>
  );
  const start = user ? "/app" : "/register";
  const make = (id: string) => (user ? `/app/create?template=${id}` : `/register?next=${encodeURIComponent(`/app/create?template=${id}`)}`);
  return (
    <>
      <section className="hero">
        <div className="pub-wrap">
          <div className="hero-card">
            <div className="hero-words">
              <p className="hero-pill"><span className="dot" aria-hidden="true" />Made for TikTok, YouTube Shorts and Instagram Reels</p>
              <h1>Grow a faceless channel <span className="glow-text">without lifting a finger</span></h1>
              <p className="lead">{PRODUCT.name} writes, narrates, illustrates and subtitles short videos in your niche, ready on your schedule.</p>
              <div className="center-row">
                <Link className="btn primary big" to={start}>{user ? "Open dashboard" : "Start for free"}</Link>
                <Link className="btn big hero-tools" to="/tools">Browse video tools</Link>
              </div>
              <p className="hero-note">{`Free trial: ${trial} credits, enough for ${trial / 2} videos · no card needed · cancel any time`}</p>
              {/* Proof, right under the buttons: the product's own channels (shared/brand.ts), never invented users or numbers. */}
              {PRODUCT.channels.length > 0 && (
                <p className="hero-proof">
                  <span>Our own channels:</span>
                  {PRODUCT.channels.map((c) => (
                    <a key={c.url} className="proof-link" href={c.url} target="_blank" rel="noopener noreferrer"><strong>{c.platform}</strong> {`${c.followers} followers`}</a>
                  ))}
                </p>
              )}
            </div>
            {shown && large ? wide && (
              <div className="player">
                {playing(large)}
                <div className="player-rail" role="group" aria-label="Choose an example video">
                  {shown.map((id) => (
                    <button key={id} type="button" aria-pressed={id === large} onClick={() => { setChosen(id); if (sounding) setSounding(id); }}>
                      {examples[id].poster && <img src={examples[id].poster} alt="" decoding="async" />}
                      <span>{templates[id].name}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : <div className="player"><SamplePhone {...reel[0]} /></div>}
            {/* On a phone: the same videos in a row to swipe. */}
            {shown ? !wide && (
              <div className="reel" aria-label={`Example videos made with ${PRODUCT.name}`}>
                {shown.map(playing)}
              </div>
            ) : (
              <div className="reel" aria-label="Example videos (drawn samples)">
                {reel.map((r) => <SamplePhone key={r.title} {...r} />)}
              </div>
            )}
          </div>
        </div>
      </section>

      <section className="pub-section">
        <div className="pub-wrap">
          <div className="pub-section-head">
            <h2 className="title">Made for every niche</h2>
            <p className="sub">Each format comes with its own script recipe, voice, art style and music. Pick one and get your first video in minutes.</p>
          </div>
          <StyleGallery to={make} first={12} />
          <p className="price-note">Already filming? Turn podcasts, interviews and streams into vertical shorts. <Link className="text-link" to={user ? "/app/clips" : `/register?next=${encodeURIComponent("/app/clips")}`}>Clip a video <ArrowRight size={15} aria-hidden="true" /></Link></p>
        </div>
      </section>

      <section className="pub-section">
        <div className="pub-wrap system">
          <div>
            <h2 className="title">Set it up once, then approve and post</h2>
            <ol className="system-steps">
              <li><h3>Pick a style</h3><p>Start from a proven faceless format, paste your own script, or tell the assistant your idea.</p></li>
              <li><h3>Shape the draft</h3><p>The AI writes the script and draws every scene. Change any word, picture, voice or subtitle before it goes out.</p></li>
              <li><h3>Stay consistent</h3><p>Set the days and times. Each episode is made ahead of its slot, or waits for your OK, then posts to your YouTube channel. Posting to TikTok and Instagram is coming soon.</p></li>
            </ol>
          </div>
          <AppMock covers={real.flatMap((id) => examples[id].poster ?? [])} />
        </div>
      </section>

      <section className="pub-section">
        <div className="pub-wrap promise-split">
          <figure className="editor-shot">
            <img src="/landing-editor.webp" width={824} height={1480} loading="lazy" decoding="async" alt="The video editor on a phone: the preview, the video's scenes, the words of the chosen scene, and the button that makes the video again with its price" />
            <figcaption>The editor: one scene open, and the price on the button before you press it.</figcaption>
          </figure>
          <div>
            <h2 className="title">What you can count on</h2>
            <p className="sub">What goes into every video, and what happens when something isn't right.</p>
            <ul className="promises">
              {promises.map(([Icon, title, text]) => (
                <li key={title}><Icon size={22} aria-hidden="true" /><div><h3>{title}</h3><p>{text}</p></div></li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      <section className="pub-section tight" id="try">
        <div className="pub-wrap">
          <div className="try-band">
            <div className="pub-section-head center">
              <h2 className="title">Try creating a free video below</h2>
              <p className="sub">Change anything and watch the preview. Create it when you like it.</p>
            </div>
            <Demo />
          </div>
        </div>
      </section>

      <section className="pub-section">
        <div className="pub-wrap">
          <div className="pub-section-head center">
            <h2 className="title">Pick your pace</h2>
            <p className="sub">Credits pay for videos: one credit per {SECONDS_PER_CREDIT} seconds. Unused credits roll over.</p>
          </div>
          <div className="plans-short"><PlanCards /></div>
          <p className="price-note"><Link className="text-link" to="/pricing">Full pricing and credit packs <ArrowRight size={15} aria-hidden="true" /></Link></p>
        </div>
      </section>

      <section className="pub-section">
        <div className="pub-wrap faq-split">
          <h2 className="title" style={{ marginTop: 0 }}>Frequently asked questions</h2>
          <Faq items={homeFaq} />
        </div>
      </section>

      <section className="pub-section tight">
        <div className="pub-wrap">
          <div className="cta-band glowing">
            <div><h2>Ready to start your channel?</h2><p>Pick a style and get your first video in minutes.</p></div>
            <Link className="btn primary big" to={start}>{user ? "Open dashboard" : "Start for free"}</Link>
          </div>
        </div>
      </section>
    </>
  );
}
