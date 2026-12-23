import { t as say } from "../../shared/i18n";
import { SITE } from "../../shared/site";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { ArrowLeft, ImagePlus, Link2, Repeat, Search, Pencil, Wand2, X } from "lucide-react";
import { api, errorText, fileUrl, newKey, post, useAuth, useAvatars, useVoices } from "../lib";
import { Switch, useToast } from "../ui";
import { StyleArt } from "../art";
import { ExampleVideo, useExamples } from "../examples";
import { StoryStylePicker } from "./StoryStyles";
import { VideoEditor } from "./EditVideo";
import { usePhoneEditor } from "./PhoneEditor";
import { creditBlock, CreditBlockNotice, MediaPicker, MusicChoice, UploadButton, useOfferedVoice, VoiceSelect } from "./pickers";
import { AvatarFace, AvatarPicker } from "./presenter-ui";
import { categories, isPresenter, isTemplate, isTest, seriesTemplates, templateIds, templates, type CategoryId, type TemplateId } from "../../shared/templates";
import { presenterQualities, presenterQualityInfo, type Avatar, type PresenterQuality } from "../../shared/presenter";
import { adCredits, adLengths, adModelNames, adModels, oneShotOf, PRODUCT_PHOTOS_MAX, type AdModel } from "../../shared/ad";
import { demoUrlProblem } from "../../shared/demo";
import { PEOPLE_PHOTOS_MAX, PEOPLE_PHOTOS_OPEN, takesPeople } from "../../shared/people";
import { languages, type MusicMood } from "../../shared/series";
import { specCredits, type StorySpec } from "../../shared/formats";
import { STORY_MAX_CHARS, storyStyles, type StoryStyle } from "../../shared/story";
import { CLIP_CREDITS, CLIP_SECONDS, PRESENTER_CREDITS, PRESENTER_SECONDS, clipModelNames, creditsLabel, presenterCredits, SECONDS_PER_CREDIT, speechSeconds, videoCredits, type ClipModel, type ClipQuality } from "../../shared/credits";
import "./create.css";

// Create: pick a faceless style, say what the video is about, get a free draft (the script and what every picture
// shows), shape it in the editor, then make it — the only step that spends credits.

const DEMO_DRAFT = "hss-demo-draft";
const lengths = [30, 45, 60, 90];

function Gallery({ onPick, admin }: { onPick: (id: TemplateId) => void; admin: boolean }) {
  const examples = useExamples();
  const { avatars } = useAvatars();
  const [category, setCategory] = useState<CategoryId | "all">("all");
  const [query, setQuery] = useState("");
  // A style still being tested (none now) is an administrator's to see; a category shows when it has a style to show.
  // An avatar video is offered where presenters are (an administrator sees it before, to set them up).
  const offered = templateIds.filter((id) => (admin || !isTest(id)) && (!isPresenter(id) || admin || avatars.length > 0));
  const shown = offered.filter((id) => (category === "all" || templates[id].category === category) &&
    (!query.trim() || `${templates[id].name} ${templates[id].short}`.toLowerCase().includes(query.trim().toLowerCase())));
  return (
    <div className="stack" style={{ gap: 18 }}>
      <label className="search-field"><Search size={18} aria-hidden="true" /><input className="input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search styles: scary, history, POV…" aria-label="Search styles" /></label>
      <div className="filters" role="group" aria-label="Categories">
        <button type="button" className="filter" aria-pressed={category === "all"} onClick={() => setCategory("all")}>All</button>
        {categories.filter((c) => offered.some((id) => templates[id].category === c.id)).map((c) => <button key={c.id} type="button" className="filter" aria-pressed={category === c.id} onClick={() => setCategory(c.id)}>{c.name}</button>)}
      </div>
      <div className="template-grid">
        {shown.map((id) => {
          const t = templates[id];
          return (
            <button key={id} type="button" className="template-card" onClick={() => onPick(id)}>
              <span className="art">
                {"popular" in t && t.popular && <span className="chip solid pop">Popular</span>}
                {isTest(id) && <span className="chip solid pop">Admin test</span>}
                {examples[id] ? <ExampleVideo example={examples[id]} /> : isPresenter(id) && avatars[0]?.preview ? <img src={avatars[0].preview} alt="" loading="lazy" /> : <StyleArt style={t.style} />}
              </span>
              <strong>{t.name}</strong>
              <small>{t.short}</small>
            </button>
          );
        })}
        {!shown.length && <p className="muted">No style matches “{query}”.</p>}
      </div>
    </div>
  );
}

/**
 * Photos the video is made with (an ad's product, a greeting's people): small previews, each with a button to take it
 * out, and two ways to add one, an upload or one of the owner's files.
 */
function PhotoField({ label, hint, photos, max, onChange, alt, pick, optional = false }: {
  label: string; hint: string; photos: string[]; max: number; onChange: (photos: string[]) => void; alt: (n: number) => string; pick: string; optional?: boolean;
}) {
  const [picking, setPicking] = useState(false);
  // Several uploads finish one after another: each is added to the list as it is then.
  const list = useRef(photos);
  list.current = photos;
  const add = (id: string) => { if (!list.current.includes(id) && list.current.length < max) onChange([...list.current, id]); };
  return (
    <div className="field"><span>{label}{optional && <> <span className="muted small">(optional)</span></>}</span>
      <div className="product-photos">
        {photos.map((id, n) => (
          <span key={id} className="product-photo">
            <img src={fileUrl(id)} alt={alt(n + 1)} />
            <button type="button" className="icon-btn" aria-label={`Remove photo ${n + 1}`} onClick={() => onChange(photos.filter((x) => x !== id))}><X size={14} aria-hidden="true" /></button>
          </span>
        ))}
        {photos.length < max && (
          <span className="row wrap" style={{ gap: 8 }}>
            <UploadButton type="image" multiple label="Upload photos" onUploaded={(a) => add(a.id)} />
            <button type="button" className="btn" onClick={() => setPicking(true)}><ImagePlus size={16} aria-hidden="true" /> Choose from your files</button>
          </span>
        )}
      </div>
      <span className="hint">{hint}</span>
      {picking && <MediaPicker type="image" title={pick} onPick={(a) => { add(a.id); setPicking(false); }} onClose={() => setPicking(false)} />}
    </div>
  );
}

type Form = {
  prompt: string; script: string; title: string; animal: string; object: string; seconds: number;
  language: string; voiceId: string; style: StoryStyle; music: MusicMood; musicTrackId: string | null; subject: string;
  /** Sound effects from the library: a whoosh on scene changes and sounds the writer picks (changed in the editor). */
  sounds: boolean;
  /** Cinematic (shared/film.ts): every scene an AI clip of this quality and, for an administrator, model. */
  film: boolean; filmQuality: ClipQuality; filmModel: ClipModel | "";
  /** A product ad (shared/ad.ts): the photos of the product (the owner's uploads) and what it is called. */
  photos: string[]; productName: string; adModel: AdModel;
  /** A product demo (shared/demo.ts): the address of the app it is recorded on. */
  appUrl: string;
  /** Photos of the people a greeting is for (shared/people.ts), and the owner's word that they may use them. */
  people: string[]; peopleConsent: boolean;
  /** An avatar video (shared/presenter.ts): who says it and how well animated, and whether the words are the owner's own. */
  avatarId: string; presenterQuality: PresenterQuality; ownWords: boolean;
};
/** Text that reads like a whole story rather than a topic: long, or several lines. */
const storyLike = (text: string) => text.trim().length >= 280 || text.trim().split(/\n\s*\n|\n/).filter(Boolean).length >= 4;
/** A mashup's animal and object from "A shark + a sneaker" (how the tool page and its ideas pass them). */
export function mashupParts(prompt: string): { animal: string; object: string } {
  const [animal = "", object = ""] = prompt.split("+").map((part) => part.trim().replace(/^(an?|the)\s+/i, "").slice(0, 60));
  return prompt.includes("+") ? { animal, object } : { animal: "", object: "" };
}
const formFor = (id: TemplateId, prompt = ""): Form => {
  const t = templates[id];
  const mashup = t.kind === "mashup" ? mashupParts(prompt) : { animal: "", object: "" };
  return { prompt, script: "", title: "", ...mashup, seconds: t.seconds, language: SITE.narration, voiceId: t.voice, style: t.style, music: t.music, musicTrackId: null, subject: "", sounds: true, film: false, filmQuality: "regular", filmModel: "", photos: [], productName: "", adModel: "minimax", appUrl: "", people: [], peopleConsent: false, avatarId: "", presenterQuality: "regular", ownWords: false };
};

/**
 * Who says an avatar video: the presenter chosen (the first one offered until then) and the quality it is animated in.
 */
function PresenterField({ avatar, quality, onChange, admin }: { avatar: Avatar | undefined; quality: PresenterQuality; onChange: (avatar: Avatar, quality: PresenterQuality) => void; admin: boolean }) {
  const { avatars, loading } = useAvatars();
  const [picking, setPicking] = useState(false);
  if (!loading && !avatars.length) {
    return (
      <p className="notice warn small">
        On-screen presenters aren't offered on this site right now.
        {admin && <> Add them in <Link className="link" to="/app/admin?tab=avatars">Admin → Presenters</Link> (it needs the HeyGen key).</>}
      </p>
    );
  }
  return (
    <div className="field"><span>Presenter</span>
      <div className="presenter-current">
        <AvatarFace avatar={avatar} />
        <span className="grow" style={{ minWidth: 0 }}>
          <span className="name" translate="no">{avatar?.name ?? "…"}</span>
          <span className="small muted">AI presenter</span>
        </span>
        <button type="button" className="btn sm" disabled={loading} onClick={() => setPicking(true)}>Change</button>
      </div>
      <div className="seg small-seg" role="group" aria-label="Presenter quality" style={{ marginTop: 8 }}>
        {presenterQualities.map((q) => (
          <button key={q} type="button" aria-pressed={quality === q} disabled={!avatar?.qualities.includes(q)} onClick={() => avatar && onChange(avatar, q)}>
            {`${say(presenterQualityInfo[q].name)} · ${creditsLabel(PRESENTER_CREDITS[q])} per ${PRESENTER_SECONDS} s`}
          </button>
        ))}
      </div>
      <span className="hint">{presenterQualityInfo[quality].note}. The presenter speaks the voice you choose below, lip-synced to it, on camera the whole video.</span>
      {picking && <AvatarPicker value={avatar?.id ?? ""} onClose={() => setPicking(false)} onPick={(a) => { setPicking(false); onChange(a, a.qualities.includes(quality) ? quality : a.qualities[0]); }} />}
    </div>
  );
}

export function Create() {
  const { user, refresh } = useAuth();
  const toast = useToast();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const param = params.get("template") || "";
  // A style still being tested opens for administrators only.
  const template = isTemplate(param) && (!isTest(param) || !!user?.admin) ? param : null;
  const [form, setForm] = useState<Form>(() => formFor(template || "facts", params.get("prompt") || ""));
  const [spec, setSpec] = useState<StorySpec | null>(null);
  // On a phone the draft's editor is a screen of its own over the brief: opened for each new draft, closed by going
  // back, and the draft stays until another one is written.
  const editor = usePhoneEditor();
  const [drafts, setDrafts] = useState(0);
  useEffect(() => { if (drafts && template && editor.phone && !editor.open) editor.show(); }, [drafts]); // eslint-disable-line react-hooks/exhaustive-deps -- once per draft
  const opened = editor.phone && !editor.open ? null : spec;
  const [writing, setWriting] = useState(false);
  const [making, setMaking] = useState(false);
  // A product ad's page (server/product-import.ts): its link, and whether it is being read.
  const [page, setPage] = useState("");
  const [reading, setReading] = useState(false);
  const [key] = useState(newKey);
  // A story pasted as a topic, taken to Text to video with the choices made so far (see the hint under the topic).
  const carry = useRef<Partial<Form> | null>(null);
  // A new style starts from its own choices; a draft from the home page's demo fills in the storytime story.
  useEffect(() => {
    if (!template) return;
    const next = formFor(template, params.get("prompt") || "");
    if (carry.current) Object.assign(next, carry.current);
    carry.current = null;
    if (params.get("draft") === "demo") {
      try {
        const d = JSON.parse(localStorage.getItem(DEMO_DRAFT) || "null");
        if (d?.template === template) Object.assign(next, { title: String(d.title || ""), script: String(d.script || "") });
      } catch { /* nothing stored */ }
    }
    setForm(next);
    setSpec(null);
    // A draft the assistant wrote (src/app/Agent.tsx) opens in the editor as it is.
    const drafted = params.get("agentDraft");
    if (drafted) {
      api<{ spec: StorySpec }>(`/agent/drafts/${encodeURIComponent(drafted)}`).then((d) => { setSpec(d.spec); setDrafts((n) => n + 1); }).catch((e) => toast(errorText(e), "bad"));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the style changes
  }, [template]);
  const set = (patch: Partial<Form>) => setForm((f) => ({ ...f, ...patch }));
  // A template's voice that is no longer offered gives way to the default voice.
  useOfferedVoice(form.voiceId, (voiceId) => set({ voiceId }));
  const left = user ? Math.max(0, user.limit - user.used) : null;
  const t = template ? templates[template] : null;
  // An avatar video (shared/presenter.ts): a presenter says the words on camera. The first one offered until one is chosen.
  const avatarVideo = !!template && isPresenter(template);
  const { avatars } = useAvatars();
  const { voices } = useVoices();
  const avatar = avatarVideo ? avatars.find((a) => a.id === form.avatarId) ?? avatars[0] : undefined;
  const presenterQuality: PresenterQuality = avatar && !avatar.qualities.includes(form.presenterQuality) ? avatar.qualities[0] : form.presenterQuality;
  /** The presenter chosen; a voice of the other gender gives way to the first one that suits them. */
  const setPresenter = (a: Avatar, quality: PresenterQuality) => {
    const voice = voices.find((v) => v.id === form.voiceId);
    const suited = a.gender && voice?.gender && voice.gender !== "neutral" && voice.gender !== a.gender ? voices.find((v) => v.gender === a.gender) : undefined;
    set({ avatarId: a.id, presenterQuality: quality, ...(suited && { voiceId: suited.id }) });
  };
  // Until one is chosen, the first presenter offered is, with a voice that suits them.
  useEffect(() => {
    if (avatarVideo && !form.avatarId && avatars.length && voices.length) setPresenter(avatars[0], avatars[0].qualities.includes("regular") ? "regular" : avatars[0].qualities[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once the presenters and the voices are known
  }, [avatarVideo, form.avatarId, avatars.length, voices.length]);
  // What the presenter says for, before the draft: the length chosen, or the owner's own words' length.
  const spoken = avatarVideo && form.ownWords ? speechSeconds(form.script) : form.seconds;
  // Any video can be cinematic, except a story over one background clip (it has no scenes to film).
  const ad = t?.kind === "ad";
  // A product demo (shared/demo.ts): the owner's app and narration; the steps are written in the draft.
  const demo = t?.kind === "demo";
  // A model that films the whole ad in one shot (shared/ad.ts), and what that allows.
  // The model an ad is filmed with: the one chosen where there is a choice (administrators), else the site's.
  const offeredModels = adModels.filter((m) => !user?.adModels || user.adModels.includes(m));
  const adModel: AdModel = offeredModels.includes(form.adModel) ? form.adModel : offeredModels[0] ?? "minimax";
  const oneShot = ad ? oneShotOf(adModel) : undefined;
  const canFilm = !!t && t.kind !== "backdrop" && !ad && !avatarVideo && !demo;
  // Photos of the people a greeting is for (shared/people.ts): a test, for administrators.
  const withPeople = !!template && takesPeople(template) && (PEOPLE_PHOTOS_OPEN || !!user?.admin);
  const cinematic = canFilm && form.film;
  const ready = !!t && (demo ? !demoUrlProblem(form.appUrl) && (!form.ownWords || form.script.trim().length >= 20) : avatarVideo ? !!avatar && (form.ownWords ? form.script.trim().length >= 20 : form.prompt.trim().length >= 2) : ad ? form.photos.length > 0 && form.prompt.trim().length >= 2 : t.kind === "script" ? form.script.trim().length >= 20 : t.kind === "mashup" ? true : t.kind === "backdrop" ? true : form.prompt.trim().length >= 2 || template === "random");
  const peopled = withPeople && form.people.length > 0;
  /** Reads the product's page: its photos join the ones chosen, its name and words fill what is still empty. */
  const readPage = async () => {
    setReading(true);
    try {
      const p = await post<{ name: string; description: string; price: string; photos: string[] }>("/media/product", { url: page });
      const words = [p.description, p.price && `${say("Price")}: ${p.price}`].filter(Boolean).join(" ");
      setForm((f) => ({ ...f, photos: [...new Set([...f.photos, ...p.photos])].slice(0, PRODUCT_PHOTOS_MAX), productName: f.productName || p.name, prompt: f.prompt || words.slice(0, STORY_MAX_CHARS) }));
      toast(p.photos.length ? "The product's page was read: check its photos and what the ad should say." : "We read the product's name and description, but couldn't fetch its photos. Add them yourself.", p.photos.length ? "good" : "info");
    } catch (e) {
      toast(errorText(e), "bad");
    } finally {
      setReading(false);
    }
  };
  const write = async () => {
    if (!template || !t) return;
    setWriting(true);
    try {
      const { spec: draft } = await post<{ spec: StorySpec }>("/story/draft", {
        template, prompt: form.prompt, script: (avatarVideo || demo) && !form.ownWords ? "" : form.script, title: form.title, mashup: { animal: form.animal, object: form.object },
        seconds: form.seconds, language: form.language, voiceId: form.voiceId, style: form.style, music: form.music, subject: avatarVideo ? "" : form.subject, sounds: form.sounds && !avatarVideo,
        ...(avatarVideo && avatar && { presenter: { avatarId: avatar.id, quality: presenterQuality } }),
        ...(form.musicTrackId && { musicTrackId: form.musicTrackId }),
        ...(cinematic && { film: { quality: form.filmQuality, ...(form.filmModel && { model: form.filmModel }) } }),
        ...(ad && { product: { assets: form.photos, name: form.productName, model: adModel } }),
        ...(demo && { demo: { url: form.appUrl.trim() }, sounds: false }),
        ...(peopled && { people: { assets: form.people, consent: true } }),
      });
      setSpec(draft);
      setDrafts((n) => n + 1);
      window.scrollTo({ top: 0 });
    } catch (e) {
      toast(errorText(e), "bad");
    } finally {
      setWriting(false);
    }
  };
  const cost = useMemo(() => (opened ? specCredits(opened, true) : demo ? videoCredits(form.ownWords ? speechSeconds(form.script) : form.seconds) : ad ? adCredits(form.seconds, adModel) : avatarVideo ? videoCredits(spoken) + presenterCredits(spoken, presenterQuality) : videoCredits(form.seconds)),
    [opened, form.seconds, form.script, form.ownWords, adModel, ad, demo, avatarVideo, spoken, presenterQuality]);
  const block = user ? creditBlock(user, cost) : null;
  const make = async () => {
    if (!spec) return;
    setMaking(true);
    try {
      const r = await post<{ id: string }>("/videos", { spec, idempotencyKey: key });
      try { localStorage.removeItem(DEMO_DRAFT); } catch { /* storage unavailable */ }
      await refresh();
      navigate(`/app/videos/${r.id}`);
    } catch (e) {
      toast(errorText(e), "bad");
      setMaking(false);
    }
  };

  if (!template || !t) {
    return (
      <div className="page">
        <div className="page-head"><div><h1>Choose a faceless style</h1><p>Story videos, POV clips, facts, brainrot, storytime or your own script.</p></div></div>
        <Gallery onPick={(id) => setParams({ template: id })} admin={!!user?.admin} />
      </div>
    );
  }
  if (opened && spec) {
    const makeButton = (big = false) => (
      <button type="button" className={`btn primary${big ? " big" : ""}`} disabled={making || !!block} onClick={make}>{making ? <span className="spinner" aria-hidden="true" /> : null} Make video · {creditsLabel(cost)}</button>
    );
    // A demo drafted from the owner's own narration holds the steps they wrote in it: writing it again would lose them.
    const again = (!spec.demo || !form.ownWords) && (
      <button type="button" className="btn" disabled={writing} onClick={write}>{writing ? <span className="spinner" aria-hidden="true" /> : <Wand2 size={16} aria-hidden="true" />} Write again</button>
    );
    if (editor.phone) return (
      <VideoEditor spec={spec} onChange={setSpec} initial creditsLeft={left} phone={{
        title: spec.title || t.name, backLabel: "Back to the brief", onBack: editor.hide, action: makeButton(),
        notice: block && <CreditBlockNotice block={block} />,
        words: <div className="stack" style={{ gap: 10, alignItems: "start" }}><p className="muted small">Nothing is made or charged until you press Make video.</p>{again}</div>,
      }} />
    );
    return (
      <div className="page create">
        <div className="page-head">
          <div>
            <button type="button" className="link" onClick={() => setSpec(null)}><ArrowLeft size={15} aria-hidden="true" /> Back to the brief</button>
            <h1 style={{ marginTop: 8 }}>{spec.title || t.name}{spec.film && <span className="chip" style={{ marginLeft: 10, verticalAlign: 6 }}>{spec.product ? "Product ad" : "Cinematic"}</span>}{oneShotOf(spec.product?.model) && <span className="chip" style={{ marginLeft: 10, verticalAlign: 6 }}>Product ad</span>}</h1>
            <p>Edit anything below. Nothing is made or charged until you press Make video.{spec.demo ? " Choose each scene and add what happens on the page while its words are said; your app is recorded when the video is made." : oneShotOf(spec.product?.model) ? " The whole ad is filmed in one shot from your photos, after its voice is recorded." : spec.product ? " Every scene is a shot filmed from your photos: the price counts each one." : spec.film ? " Every scene is an AI clip: the price counts each one." : ""}</p>
          </div>
          <div className="toolbar">
            {again}
            {makeButton()}
          </div>
        </div>
        <CreditBlockNotice block={block} />
        <VideoEditor spec={spec} onChange={setSpec} initial creditsLeft={left} />
        <div className="row" style={{ justifyContent: "flex-end", marginTop: 20 }}>
          {makeButton(true)}
        </div>
      </div>
    );
  }
  return (
    <div className="page create">
      <div className="page-head">
        <div>
          <button type="button" className="link" onClick={() => setParams({})}><ArrowLeft size={15} aria-hidden="true" /> All styles</button>
          <h1 style={{ marginTop: 8 }}>{t.name}</h1>
          <p>{t.short}. You'll see the script before anything is made.</p>
        </div>
        {seriesTemplates.includes(template) && <Link className="btn" to={`/app/series/new?template=${template}`}><Repeat size={16} aria-hidden="true" /> Make it a series</Link>}
      </div>
      {spec && (
        <div className="notice row wrap" style={{ gap: 10, marginBottom: 18 }}>
          <span className="grow">Your draft is still here. Writing another one replaces it.</span>
          <button type="button" className="btn" onClick={editor.show}><Pencil size={16} aria-hidden="true" /> Open the draft</button>
        </div>
      )}
      <div className="brief-grid">
        <div className="card stack">
          {t.kind === "script" && (
            <label className="field"><span>Your script</span>
              <textarea className="textarea" rows={9} maxLength={2400} value={form.script} placeholder={t.examples[0]} onChange={(e) => set({ script: e.target.value })} />
              <span className="hint">{form.script.length.toLocaleString(SITE.locale)} / 2,400 characters · every sentence or two becomes a scene.</span>
            </label>
          )}
          {demo && (
            <>
              <label className="field"><span>Address of your app</span>
                <input className="input" type="url" inputMode="url" maxLength={500} value={form.appUrl} translate="no" placeholder="https://your-app.com/demo" onChange={(e) => set({ appUrl: e.target.value })} />
                {form.appUrl.trim() && demoUrlProblem(form.appUrl) ? <span className="hint bad">{demoUrlProblem(form.appUrl)}</span>
                  : <span className="hint">The page the recording starts on: public, with no sign-in, on a site of your own. It is recorded at a phone's width.</span>}
              </label>
              <div className="field"><span>The narration and the steps</span>
                <div className="seg" role="group" aria-label="The narration and the steps">
                  <button type="button" aria-pressed={!form.ownWords} onClick={() => set({ ownWords: false })}>Write them for me</button>
                  <button type="button" aria-pressed={form.ownWords} onClick={() => set({ ownWords: true })}>My own narration</button>
                </div>
              </div>
              {form.ownWords ? (
                <label className="field"><span>What the narrator says</span>
                  <textarea className="textarea" rows={9} maxLength={2400} value={form.script} placeholder={t.examples[0]} onChange={(e) => set({ script: e.target.value })} />
                  <span className="hint">{`${form.script.length.toLocaleString(SITE.locale)} / 2,400 characters · about ${speechSeconds(form.script)} seconds. These exact words are said: every sentence or two becomes a scene, and you add its steps in the draft.`}</span>
                </label>
              ) : (
                <label className="field"><span>What should the demo show? <span className="muted small">(optional)</span></span>
                  <textarea className="textarea" rows={3} maxLength={1200} value={form.prompt} placeholder="How to find the pricing and what the free trial includes" onChange={(e) => set({ prompt: e.target.value })} />
                  <span className="hint">We open your app, read its pages, write the narration and the steps from what is really there, and try every step. Leave it empty and we show what the first page makes most of. It takes about a minute.</span>
                </label>
              )}
            </>
          )}
          {ad && (
            <>
              <div className="field"><span>Product page <span className="muted small">(optional)</span></span>
                <span className="row" style={{ gap: 8 }}>
                  <input className="input" type="url" inputMode="url" maxLength={2000} value={page} placeholder="https://your-shop.com/products/…" onChange={(e) => setPage(e.target.value)} style={{ flex: 1, minWidth: 0 }}
                    aria-label="Product page" onKeyDown={(e) => { if (e.key === "Enter" && page.trim() && !reading) { e.preventDefault(); void readPage(); } }} />
                  <button type="button" className="btn" disabled={!page.trim() || reading} onClick={readPage}>{reading ? <span className="spinner" aria-hidden="true" /> : <Link2 size={16} aria-hidden="true" />} Read the page</button>
                </span>
                <span className="hint">Paste the link of your product's page: its photos, name and description are filled in below. Use a product you sell, since you need the rights to its photos.</span>
              </div>
              <PhotoField label="Photos of the product" photos={form.photos} max={PRODUCT_PHOTOS_MAX} onChange={(photos) => set({ photos })} alt={(n) => `The product, view ${n}`} pick="Choose a photo of the product"
                hint={`1 to ${PRODUCT_PHOTOS_MAX} photos (JPG, PNG or WebP). The first one is the main view; add other sides and close-ups, on a plain background if you can. The ad shows the product as it is in them.`} />
              <label className="field"><span>Product name <span className="muted small">(optional)</span></span>
                <input className="input" maxLength={80} value={form.productName} placeholder="Aqua Steel bottle" onChange={(e) => set({ productName: e.target.value })} />
              </label>
              {offeredModels.length > 1 && (
                <label className="field"><span>Video model <span className="muted small">(administrators only)</span></span>
                  <select className="select" value={adModel} onChange={(e) => { const adModel = e.target.value as AdModel; set({ adModel, seconds: Math.min(form.seconds, oneShotOf(adModel)?.max ?? form.seconds) }); }}>
                    {offeredModels.map((m) => <option key={m} value={m}>{adModelNames[m]}</option>)}
                  </select>
                  <span className="hint">{oneShot
                    ? `One request films the whole ad, up to ${oneShot.max} seconds, and cuts between its shots itself. About ${oneShot.times} times the price of MiniMax.`
                    : adModel === "heygen" ? "Every shot is drawn with your photos and filmed on its own from that picture, without the photos. The cheapest of the four."
                    : "Every shot is drawn with your photos and filmed on its own, about 5 seconds each. A single shot can be made again later."}</span>
                </label>
              )}
              <label className="field"><span>What is it, and what should the ad say?</span>
                <textarea className="textarea" rows={4} maxLength={STORY_MAX_CHARS} value={form.prompt} placeholder={t.examples[0]} onChange={(e) => set({ prompt: e.target.value })} />
                <span className="hint">What it is, who it is for and what makes it good. The ad says only what you write here: no invented prices or claims.</span>
              </label>
            </>
          )}
          {t.kind === "mashup" && (
            <div className="form-row">
              <label className="field"><span>Animal</span><input className="input" maxLength={60} value={form.animal} placeholder="Shark" onChange={(e) => set({ animal: e.target.value })} /></label>
              <label className="field"><span>Object</span><input className="input" maxLength={60} value={form.object} placeholder="Sneaker" onChange={(e) => set({ object: e.target.value })} /></label>
            </div>
          )}
          {t.kind === "backdrop" && (
            <>
              <label className="field"><span>Title question <span className="muted small">(optional)</span></span>
                <input className="input" maxLength={140} value={form.title} placeholder={t.examples[0]} onChange={(e) => set({ title: e.target.value })} />
              </label>
              <label className="field"><span>Your story <span className="muted small">(optional: leave empty and the AI writes it)</span></span>
                <textarea className="textarea" rows={6} maxLength={2400} value={form.script} onChange={(e) => set({ script: e.target.value })} />
              </label>
            </>
          )}
          {avatarVideo && (
            <>
              <PresenterField avatar={avatar} quality={presenterQuality} onChange={setPresenter} admin={!!user?.admin} />
              <div className="field"><span>What the presenter says</span>
                <div className="seg" role="group" aria-label="What the presenter says">
                  <button type="button" aria-pressed={!form.ownWords} onClick={() => set({ ownWords: false })}>Write it for me</button>
                  <button type="button" aria-pressed={form.ownWords} onClick={() => set({ ownWords: true })}>My own words</button>
                </div>
              </div>
              {form.ownWords ? (
                <label className="field"><span>Your words</span>
                  <textarea className="textarea" rows={8} maxLength={2400} value={form.script} placeholder="Write or paste exactly what the presenter should say." onChange={(e) => set({ script: e.target.value })} />
                  <span className="hint">{`${form.script.length.toLocaleString(SITE.locale)} / 2,400 characters · said as written, about ${speechSeconds(form.script)} seconds.`}</span>
                </label>
              ) : (
                <label className="field"><span>What is it about?</span>
                  <textarea className="textarea" rows={3} maxLength={STORY_MAX_CHARS} value={form.prompt} placeholder={t.examples[0]} onChange={(e) => set({ prompt: e.target.value })} />
                  <span className="row wrap" style={{ gap: 6 }}>{t.examples.map((x) => <button key={x} type="button" className="chip button" onClick={() => set({ prompt: say(x) })}>{x}</button>)}</span>
                </label>
              )}
            </>
          )}
          {!avatarVideo && (t.kind === "story" || t.kind === "pov") && (
            <label className="field"><span>{t.kind === "pov" ? "Scenario" : template === "custom" ? "What's the video about?" : "Topic or idea"}</span>
              <textarea className="textarea" rows={storyLike(form.prompt) ? 8 : 3} maxLength={STORY_MAX_CHARS} value={form.prompt} placeholder={t.examples[0]} onChange={(e) => set({ prompt: e.target.value })} />
              {t.kind === "story" && storyLike(form.prompt) ? (
                <span className="hint">
                  This reads like a whole story: it will be retold in this style at the length you choose. Want your exact words, scene by
                  scene?{" "}
                  <button type="button" className="link" onClick={() => {
                    carry.current = { script: form.prompt, style: form.style, voiceId: form.voiceId, music: form.music, musicTrackId: form.musicTrackId, language: form.language, subject: form.subject };
                    setParams({ template: "script" });
                  }}>Use Text to video</button>
                </span>
              ) : (
                <span className="row wrap" style={{ gap: 6 }}>{t.examples.map((x) => <button key={x} type="button" className="chip button" onClick={() => set({ prompt: say(x) })}>{x}</button>)}</span>
              )}
            </label>
          )}
          {withPeople && (
            <>
              <PhotoField optional label="Photos of the people you're greeting" photos={form.people} max={PEOPLE_PHOTOS_MAX} onChange={(people) => set({ people, ...(people.length === 0 && { peopleConsent: false }) })}
                alt={(n) => `Photo ${n} of the people`} pick="Choose a photo of the people"
                hint={`Up to ${PEOPLE_PHOTOS_MAX} photos (JPG, PNG or WebP) with clear faces. The video's pictures are drawn with them, so the people appear in its scenes in the art style you choose. The photos themselves are not shown.`} />
              {form.people.length > 0 && (
                <label className="row" style={{ gap: 10, alignItems: "flex-start" }}>
                  <input type="checkbox" checked={form.peopleConsent} onChange={(e) => set({ peopleConsent: e.target.checked })} style={{ marginTop: 3 }} />
                  <span className="small">I have these people's permission to use their photos in this video (for a child, their parent's or guardian's).</span>
                </label>
              )}
            </>
          )}
          {t.kind !== "script" && t.kind !== "backdrop" && !(demo && form.ownWords) && !(avatarVideo && form.ownWords) && (
            <label className="field"><span>Length</span>
              <div className="seg" role="group" aria-label="Length">
                {(ad ? adLengths.filter((n) => !oneShot || n <= oneShot.max) : lengths).map((n) => <button key={n} type="button" aria-pressed={form.seconds === n} onClick={() => set({ seconds: n })}>{n < 60 ? `${n} s` : n === 60 ? "1 min" : "1½ min"}</button>)}
              </div>
              {ad && oneShot ? <span className="hint">{`About ${creditsLabel(adCredits(form.seconds, adModel))}: the video, and its one shot. The draft shows the exact price before anything is charged.`}</span>
                : ad ? <span className="hint">{`About ${creditsLabel(adCredits(form.seconds, adModel))}: the video, and a filmed shot for every ${CLIP_SECONDS} seconds of it. The draft shows the exact price before anything is charged.`}</span>
                : avatarVideo ? <span className="hint">{`About ${creditsLabel(cost)}: the video (${videoCredits(form.seconds)}) and the presenter (${presenterCredits(form.seconds, presenterQuality)}). The draft shows the exact price before anything is charged.`}</span>
                : <span className="hint">{creditsLabel(videoCredits(form.seconds))} to make (1 per {SECONDS_PER_CREDIT} seconds).</span>}
            </label>
          )}
          <div className="form-row">
            <label className="field"><span>Narration language</span>
              <select className="select" value={form.language} onChange={(e) => set({ language: e.target.value })}>{languages.map(([c, n]) => <option key={c} value={c}>{n}</option>)}</select>
            </label>
            <div className="field"><span>Voice</span>
              <VoiceSelect value={form.voiceId} onChange={(voiceId) => set({ voiceId })} />
            </div>
          </div>
          <MusicChoice label="Music" mood={form.music} trackId={form.musicTrackId} onChange={({ mood, trackId }) => set({ music: mood, musicTrackId: trackId })}
            moodName={(m) => (m === "auto" ? "Pick one that fits" : m === "none" ? "No music" : m[0].toUpperCase() + m.slice(1))} />
          {!ad && !avatarVideo && !demo && <div className="field">
            <span className="row" style={{ gap: 10 }}>
              <Switch checked={form.sounds} onChange={(sounds) => set({ sounds })} label="Sound effects" />
              <span>Sound effects</span>
            </span>
            <span className="hint">A whoosh on scene changes and sounds for scenes you'd hear (fire, waves, a crowd). Add, change or remove them in the editor.</span>
          </div>}
          {canFilm && (
            <div className="field">
              <span className="row" style={{ gap: 10 }}>
                <Switch checked={form.film} onChange={(film) => set({ film })} label="Cinematic" />
                <span>Cinematic</span>
              </span>
              <span className="hint">
                Made like an AI short film: every scene is an AI clip with its own camera move, scenes change on hard cuts, and the whole video gets a film look (grade and grain). Each clip costs credits on top of the video; the draft shows the total before anything is charged.
              </span>
              {form.film && (
                <div className="form-row" style={{ marginTop: 8 }}>
                  <label className="field"><span className="small">Clip quality</span>
                    <select className="select" value={form.filmQuality} onChange={(e) => set({ filmQuality: e.target.value as ClipQuality })}>
                      <option value="regular">Regular · 720p</option>
                      <option value="high">High · 1080p</option>
                    </select>
                    <span className="hint">{CLIP_CREDITS[form.filmQuality]} credit{CLIP_CREDITS[form.filmQuality] === 1 ? "" : "s"} per {CLIP_SECONDS} seconds of clip.</span>
                  </label>
                  {(user?.clipModels?.length ?? 0) > 1 && (
                    <label className="field"><span className="small">Clip model</span>
                      <select className="select" value={form.filmModel} onChange={(e) => set({ filmModel: e.target.value as ClipModel | "" })}>
                        <option value="">Everyone's model</option>
                        {user!.clipModels!.map((m) => <option key={m} value={m}>{clipModelNames[m]}</option>)}
                      </select>
                      <span className="hint">Only some models make sound with their clips.</span>
                    </label>
                  )}
                </div>
              )}
            </div>
          )}
          {t.kind !== "backdrop" && !ad && !avatarVideo && !demo && (
            <label className="field"><span>Main character <span className="muted small">(optional)</span></span>
              <input className="input" maxLength={300} value={form.subject} placeholder="A curious orange fox with a blue scarf" onChange={(e) => set({ subject: e.target.value })} />
              <span className="hint">Drawn the same way in every picture.</span>
            </label>
          )}
        </div>
        <div className="card stack">
          {demo ? (
            <p className="muted small">
              A product demo records your web app in a real browser while its narration is said: clicks, typing, highlights and zooms happen when their words do, with subtitles and music over it. In the draft you
              check and change the words and the steps scene by scene. The video costs what its length does; the recording is free, also when you change the steps and make it again. Nothing posts until you post it.
            </p>
          ) : ad ? (
            <p className="muted small">{oneShot
              ? "The whole ad is filmed in one shot from your photos, with its own sound, as long as its voiceover. A voiceover in the voice you chose, subtitles and music go over it. You can change every line and shot in the draft."
              : "Each shot is drawn with your photos, so it shows your product in the shot's setting, then filmed for a few seconds with its own sound. A voiceover in the voice you chose, subtitles and music go over the shots. You can change every line and shot in the draft."}</p>
          ) : avatarVideo ? (
            <>
              <p className="muted small">
                An avatar video shows the presenter on camera for the whole video, saying your words in the voice you chose, with subtitles. No pictures are made. In the draft you can change every
                line, add music, or switch to the presenter between pictures.
              </p>
              {form.ownWords && form.script.trim().length >= 20 && <p className="muted small">{`About ${creditsLabel(cost)} for these words: the video (${videoCredits(spoken)}) and the presenter (${presenterCredits(spoken, presenterQuality)}). The draft shows the exact price before anything is charged.`}</p>}
            </>
          ) : t.kind === "backdrop" ? (
            <p className="muted small">Storytime videos play your story over a looping background clip from the library, with bold subtitles. You can swap the clip in the editor.</p>
          ) : (
            <>
              <span className="label">Art style · {storyStyles[form.style].name}</span>
              <StoryStylePicker value={form.style} onChange={(style) => set({ style })} />
            </>
          )}
          <button type="button" className="btn primary big block" disabled={!ready || writing || (peopled && !form.peopleConsent)} onClick={write} style={{ marginTop: 8 }}>
            {writing ? <><span className="spinner" aria-hidden="true" /> {demo && !form.ownWords ? "Opening your app and writing…" : "Writing your draft…"}</> : <><Wand2 size={18} aria-hidden="true" /> Write the draft (free)</>}
          </button>
          {ready && peopled && !form.peopleConsent && <p className="hint center">Confirm that you have these people's permission first.</p>}
          {!ready && <p className="hint center">{demo ? (form.ownWords && !demoUrlProblem(form.appUrl) ? "Write at least a sentence or two of narration." : "Give your app's address first.") : avatarVideo ? (!avatar ? "Choose a presenter first." : form.ownWords ? "Write at least a sentence or two." : "Say what it is about first.") : ad ? (form.photos.length ? "Say what the product is first." : "Add a photo of the product first.") : t.kind === "script" ? "Paste at least a sentence or two." : "Give it a topic first."}</p>}
          <CreditBlockNotice block={block} />
        </div>
      </div>
    </div>
  );
}
