import { SITE } from "../../shared/site";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AppWindow, AudioLines, Captions, Clapperboard, Coins, Film, Heading, Image as ImageIcon, Library, Merge, MousePointerClick, Music, RefreshCw, Scissors, Send, Sparkles, Star, TextCursorInput, Trash2, Type,
  UserRound, Wand2,
} from "lucide-react";
import { api, errorText, fileUrl, post, useAuth, useAvatars, useVoices, type Asset, type LibraryItem } from "../lib";
import { Switch, useToast } from "../ui";
import { CaptionStylePicker, EditorSection } from "./CaptionPickers";
import { LibraryPicker, MediaPicker, PlayButton, useOfferedVoice, usePreviewAudio, VoiceSelect } from "./pickers";
import { StoryPreview, type ScenePicture } from "./StoryPreview";
import { StoryTimeline } from "./StoryTimeline";
import { PhoneEditor, type PhoneFrame, type PhoneTool } from "./PhoneEditor";
import { StoryStylePicker } from "./StoryStyles";
import { PresenterSection } from "./presenter-ui";
import { SceneSound, SoundSection, useSoundLibrary } from "./sound-ui";
import {
  clockText, mergeScenes, moveEdge, sceneIndex, segmentsOf, splitScene, toggleKey, useStoryClock, useStoryPlayer, type UploadTiming,
} from "./story-model";
import { pendingClipCredits, filmClock, isFilm, narrationCurrent, pendingMedia, presenterCurrent, presenterNeeded, showsPresenter, specCredits, spokenSeconds, type StorySpec, freeRedos, redoKey, FREE_REDO_SCENES } from "../../shared/formats";
import { oneShotOf } from "../../shared/ad";
import { demoRecorded } from "../../shared/formats";
import { demoCardOver, demoStepsSeconds } from "../../shared/demo";
import { DemoSection, DemoSteps } from "./demo-ui";
import { shotSeconds, takeKey } from "../../shared/drama";
import { presenterLayoutInfo, presenterQualityInfo } from "../../shared/presenter";
import {
  FPS, clipFor, normWord, placeOf, storyLengths, storyScript, storyStyles, storyTransitions, textWords, transitionInfo, voiceToneNames, voiceTones, STORY_MAX_CHARS, STORY_MAX_SCENES,
  STORY_MAX_SECONDS, type SceneSource, type StoryScene, type StoryStyle, type StoryTransition,
} from "../../shared/story";
import { styledCaptions } from "../../shared/captions";
import { overlayItems } from "../../shared/overlay";
import { FRAME } from "../../shared/render";
import {
  CLIP_CREDITS, CLIP_SECONDS, PICTURES_PER_CREDIT, SECONDS_PER_CREDIT, clipCredits, clipModelNames, clipQualities, creditsLabel, pictureCredits, presenterCredits, speechSeconds, videoCredits,
  voiceCredits, type ClipModel, type ClipQuality,
} from "../../shared/credits";
import { headlineFor } from "../../shared/headline";
import "./story.css";

// The video editor: the preview and the selected scene, the timeline of the whole voice, the on-screen title, the
// presenter, the subtitles, the background clip, the music, the sound effects, and the plan with its exact price. Nothing is paid until
// the video is made: then its run makes what is still missing (the voice, AI pictures, AI clips, the presenter),
// refunded if it fails. On a phone the same parts are one screen, a tool at a time (PhoneEditor.tsx).

type Known = { url: string; kind: "image" | "video"; duration: number; name: string };
/** What the editor knows of a library clip or picture. */
const libraryKnown = (i: LibraryItem): Known => ({ url: i.url, kind: i.kind === "image" ? "image" : "video", duration: i.duration, name: i.name });
const sourceNames: Record<SceneSource, string> = { image: "AI picture", clip: "AI clip", own: "My media", library: "Library" };
const clipQualityNames: Record<ClipQuality, string> = { regular: "Regular", high: "High" };
const sourceIcons: Record<SceneSource, typeof ImageIcon> = { image: ImageIcon, clip: Film, own: Sparkles, library: Library };
const transitionName = (t: StoryTransition) => (t === "auto" ? "Auto (varied)" : t === "cut" ? "Cut" : transitionInfo[t].name);

/** The editor's state of a narrated video: its clock, its pictures and what the preview plays. */
function useStoryMedia(spec: StorySpec) {
  const [known, setKnown] = useState<Record<string, Known>>({});
  const asked = useRef(new Set<string>());
  const remember = useCallback((id: string, k: Known) => setKnown((m) => ({ ...m, [id]: k })), []);
  // Own files and library clips and pictures in the scenes: what they are and where to show them.
  useEffect(() => {
    for (const s of spec.scenes) {
      if (s.source !== "own" || !s.assetId || asked.current.has(s.assetId)) continue;
      asked.current.add(s.assetId);
      const id = s.assetId;
      void api<{ asset: Asset }>(`/media/${id}`).then(({ asset }) => remember(id, { url: asset.url, kind: asset.mime.startsWith("video/") ? "video" : "image", duration: asset.duration, name: asset.name })).catch(() => {});
    }
    const items = [...new Set(spec.scenes.map((s) => (s.source === "library" ? s.libraryId : undefined)).filter((id): id is string => !!id && !asked.current.has(id)))];
    if (items.length) {
      items.forEach((id) => asked.current.add(id));
      void api<{ items: LibraryItem[] }>(`/library?ids=${items.join(",")}`).then(({ items }) => items.forEach((i) => remember(i.id, libraryKnown(i)))).catch(() => {});
    }
  }, [spec.scenes, remember]);
  const picture = useCallback((s: StoryScene, seconds: number): ScenePicture => {
    // An AI clip starts from its picture: shown until the clip's frames are there.
    // A film's shot plays its take with its own sound: the line is said in the clip.
    if (s.source === "clip" && s.clipId && s.acted) return { url: fileUrl(s.clipId), kind: "video", sound: true, trim: s.take?.trim ?? 0, ...(s.imageId && { poster: fileUrl(s.imageId) }) };
    if (s.source === "clip" && s.clipId) return { url: fileUrl(s.clipId), kind: "video", ...(s.imageId && { poster: fileUrl(s.imageId) }) };
    if ((s.source === "image" || s.source === "clip") && s.imageId) return { url: fileUrl(s.imageId), kind: "image" };
    if (s.source === "own" && s.assetId && known[s.assetId]) return { url: known[s.assetId].url, kind: known[s.assetId].kind, loop: known[s.assetId].duration < seconds - 1 };
    if (s.source === "library" && s.libraryId && known[s.libraryId]) {
      const k = known[s.libraryId];
      return k.kind === "image" ? { url: k.url, kind: "image" } : { url: k.url, kind: "video", loop: k.duration < seconds - 1 };
    }
    return { pending: s.source === "own" || s.source === "library" ? `Choose ${s.source === "own" ? "your picture or video" : "a library clip or picture"}` : s.description, label: sourceNames[s.source] };
  }, [known]);
  return { known, remember, picture };
}

export function StoryEditor({ spec, onChange, initial, before, upload, renderedSeconds, creditsLeft, music, onMusic, backdrop, onBackdrop, post: postText, phone }: {
  spec: StorySpec; onChange: (spec: StorySpec) => void;
  /** The made video as it is stored: an edit is priced against it, and a scene's first redo is free, for a few scenes (freeRedos). */
  before?: StorySpec;
  /** A new video (priced by its length) rather than an edit of a made one (priced by what it makes again). */
  initial: boolean;
  /** The words of an owner's recording. */
  upload: UploadTiming | null;
  /** The made video's length (the voice's), when it was rendered. */
  renderedSeconds?: number;
  creditsLeft: number | null;
  /** The name of the music track, if any; `onMusic` opens the music picker. */
  music: string | null; onMusic: () => void;
  /** The background clip (a library clip), if any: its name and where it plays; `onBackdrop` opens the clip picker. */
  backdrop: { name: string; url: string; duration: number } | null; onBackdrop: () => void;
  /** On a phone: the post's title, description and hashtags, a tool of its own (EditVideo.tsx). */
  post?: ReactNode;
  /** On a phone: what stands around the editor, which takes the whole screen. */
  phone?: PhoneFrame;
}) {
  const clock = useStoryClock(spec, upload, renderedSeconds);
  const segments = useMemo(() => segmentsOf(spec, clock.timing), [spec, clock.timing]);
  const player = useStoryPlayer(clock.duration);
  const media = useStoryMedia(spec);
  const sounds = useSoundLibrary();
  const [chosen, setSelected] = useState(0);
  // The scenes can be replaced as a whole by fewer (Write again, an undo): the selection stays on one of them, so the
  // inspector and its edits act on the scene it shows.
  const selected = sceneIndex(chosen, spec.scenes.length);
  const [picker, setPicker] = useState<null | "image" | "video" | "library">(null);
  const [tool, setTool] = useState("words");
  const audio = usePreviewAudio();
  const scene = spec.scenes[selected];
  const timed = clock.timing.scenes;
  const { byId: avatarById, avatars } = useAvatars();
  const avatar = spec.presenter ? avatarById(spec.presenter.avatarId) : undefined;
  // The presenter's scenes play its video at the voice's time (made for these words), else show the avatar.
  const presenterPicture = useMemo((): ScenePicture | null => {
    if (!spec.presenter) return null;
    if (presenterCurrent(spec)) return { url: fileUrl(spec.presented!.assetId), kind: "video", synced: true };
    return avatar?.preview ? { url: avatar.preview, kind: "image" } : { pending: `${avatar?.name ?? "The presenter"} speaks this scene`, label: "Presenter" };
  }, [spec, avatar]);
  // A demo (shared/demo.ts) plays its recording on the voice's clock, once it is made for these words and steps.
  const demoPicture = useMemo((): ScenePicture | null => (!spec.demo ? null
    : demoRecorded(spec) ? { url: fileUrl(spec.backdrop!.assetId!), kind: "video", synced: true } : { pending: "Your app is recorded here when the video is made", label: "Recording" }), [spec]);
  const pictures = useMemo(() => spec.scenes.map((s, i): ScenePicture => (demoPicture ? demoPicture : spec.backdrop && backdrop
    ? { url: backdrop.url, kind: "video" as const, loop: true }
    : presenterPicture && showsPresenter(spec, i) ? presenterPicture : media.picture(s, timed[i].end - timed[i].start))), [spec, backdrop, media, timed, presenterPicture, demoPicture]);
  // An AI clip's still is the picture it was made from; the presenter's is the avatar.
  const thumbs = useMemo(() => spec.scenes.map((s, i) => (showsPresenter(spec, i) ? avatar?.preview ?? null
    : s.imageId && (s.source === "image" || s.source === "clip") ? fileUrl(s.imageId) : "url" in pictures[i] && pictures[i].kind === "image" ? (pictures[i] as { url: string }).url : null)), [spec, pictures, avatar]);
  const audioUrl = spec.narration.kind === "upload" ? fileUrl(spec.narration.assetId) : narrationCurrent(spec) ? fileUrl(spec.generated!.voiceAssetId) : null;
  const realWords = clock.source !== "recording" || clock.said.length > 0;
  const captions = useMemo(() => (spec.captions.enabled && realWords && clock.timing.words.length ? styledCaptions(clock.timing.words, spec.captions.style) : null),
    [spec.captions, realWords, clock.timing.words]);
  const headline = useMemo(() => {
    if (!spec.headline?.text.trim()) return null;
    const until = spec.headline.seconds > 0 ? Math.min(clock.duration, spec.headline.seconds) : clock.duration;
    return { items: overlayItems(spec.headline.text, spec.headline.look, FRAME.width, FRAME.height, { start: 0, end: until }), until };
  }, [spec.headline, clock.duration]);
  const setScenes = (scenes: StoryScene[]) => onChange({ ...spec, scenes });
  const setScene = (patch: Partial<StoryScene>) => setScenes(spec.scenes.map((s, i) => (i === selected ? { ...s, ...patch } as StoryScene : s)));
  // A picture's source is chosen scene by scene; this turns every AI picture into an AI clip at once, each as long as
  // its scene needs (5 or 10 s), made from its picture.
  const pictureScenes = spec.backdrop ? [] : spec.scenes.flatMap((s, i) => (s.source === "image" ? [{ i, seconds: clipFor(timed[i].end - timed[i].start) }] : []));
  const allClips = {
    count: pictureScenes.length,
    credits: (quality: ClipQuality) => clipCredits(pictureScenes.map((p) => ({ seconds: p.seconds, quality }))),
    apply: (quality: ClipQuality) => setScenes(spec.scenes.map((s, i) => {
      const p = pictureScenes.find((x) => x.i === i);
      return p ? { ...s, source: "clip", clipSeconds: p.seconds, clipQuality: quality } as StoryScene : s;
    })),
  };
  const { byId } = useVoices();
  const voiceName = spec.narration.kind === "voice" ? byId((spec.narration as { voiceId: string }).voiceId)?.name || "AI voice" : "Your recording";
  const film = isFilm(spec);
  const voiceLabel = film ? `The shots' own sound${filmClock(spec) ? "" : " · made with the video"}`
    : spec.narration.kind === "upload" ? `Your recording · ${clockText(clock.duration)}` : `AI voice · ${voiceName}${clock.source === "estimate" ? " · made with the video" : ""}`;
  const long = clock.duration > STORY_MAX_SECONDS;
  // The editor's parts: under each other beside a wide preview, or a tool at a time on a phone.
  const preview = (
    <StoryPreview segments={segments} scenes={timed} pictures={pictures} captions={captions} headline={headline} player={player} audioUrl={audioUrl}
      label={`Preview of the narrated video, ${spec.scenes.length} scenes, ${clockText(clock.duration)}`} />
  );
  const inspector = (part?: ScenePart) => (
    <SceneInspector part={part} spec={spec} index={selected} scene={scene} seconds={timed[selected] ? timed[selected].end - timed[selected].start : 0}
      known={media.known} onChange={setScene} pick={setPicker} initial={initial} before={before} allClips={allClips} presenter={avatar?.name ?? "The presenter"}
      sounds={sounds} onSpec={onChange}
      onSplit={(at) => setScenes(splitScene(spec.scenes, selected, at))}
      onMerge={() => setScenes(mergeScenes(spec.scenes, selected))}
      onDelete={() => { setScenes(spec.scenes.filter((_, i) => i !== selected)); setSelected(Math.max(0, selected - 1)); }} />
  );
  const timeline = (
    <StoryTimeline timing={clock.timing} segments={segments} duration={clock.duration} pictures={pictures} thumbs={thumbs} selected={selected} player={player}
      estimated={clock.source === "estimate"} estimatedNote={film ? "Estimated times until the shots are made" : undefined} voiceLabel={voiceLabel} music={music} onMusic={onMusic}
      onSelect={setSelected} onMoveEdge={(k, first) => setScenes(moveEdge(spec.scenes, k, first))} />
  );
  const tooLong = long && <p className="notice bad">This voice is {clockText(clock.duration)} long: a video can be up to 3 minutes. Shorten the script or the recording.</p>;
  const titleSection = (
    <EditorSection title="On-screen title" hint="A line at the top: a POV line or a creature's name all along, or a title card for the first seconds."
      action={<button type="button" className="btn sm" onClick={() => onChange({ ...spec, headline: spec.headline ? null : headlineFor(spec.kind, spec.title || storyScript(spec.scenes).split(/(?<=[.!?])\s/)[0] || "Title") })}>
        <Type size={14} aria-hidden="true" /> {spec.headline ? "Remove" : "Add title"}
      </button>}>
      {spec.headline && (
        <div className="row wrap" style={{ gap: 10, alignItems: "end" }}>
          <label className="field grow"><span className="small">Text</span>
            <input className="input" maxLength={140} value={spec.headline.text} onChange={(e) => onChange({ ...spec, headline: { ...spec.headline!, text: e.target.value } })} />
          </label>
          <label className="field"><span className="small">Shown</span>
            <select className="select" value={spec.headline.seconds} onChange={(e) => onChange({ ...spec, headline: { ...spec.headline!, seconds: Number(e.target.value) } })}>
              {[0, 2, 3, 4, 5, 8].map((n) => <option key={n} value={n}>{n ? `First ${n} s` : "Whole video"}</option>)}
            </select>
          </label>
          <label className="field"><span className="small">Look</span>
            <select className="select" value={spec.headline.look.background ? "card" : spec.headline.look.color === "#ffe14d" ? "loud" : "plain"}
              onChange={(e) => onChange({ ...spec, headline: { ...spec.headline!, look: headlineFor(e.target.value === "card" ? "story" : e.target.value === "loud" ? "mashup" : "pov", "x")!.look } })}>
              <option value="card">White card</option><option value="plain">White outline</option><option value="loud">Big yellow</option>
            </select>
          </label>
        </div>
      )}
    </EditorSection>
  );
  // An ad filmed in one shot (shared/ad.ts): its one clip plays behind the whole video; filming it again is new AI work.
  const filmSection = oneShotOf(spec.product?.model) && (
    <EditorSection title="The ad's film" hint="One clip, filmed from your photos and the shots' descriptions, plays behind the whole ad with its own sound."
      action={spec.backdrop ? <button type="button" className="btn sm" onClick={() => onChange({ ...spec, backdrop: null })}><Film size={14} aria-hidden="true" /> Film it again</button> : undefined}>
      <p className="muted small">{spec.backdrop ? "Changing a shot's description changes the film only when it is filmed again." : "It is filmed when the video is made, after the voice, and as long as the voice."}</p>
    </EditorSection>
  );
  // A film's shots speak for themselves: no presenter, and no clip behind them. Nor does a product ad (shared/ad.ts),
  // which is made of filmed shots, nor a demo, which shows the app.
  const plain = !film && !spec.product && !spec.demo;
  const backgroundSection = plain && (
    <EditorSection title="Background clip" hint="One clip loops behind the whole video instead of a picture per scene (storytime). No AI pictures are made."
      action={spec.backdrop
        ? <button type="button" className="btn sm ghost" onClick={() => onChange({ ...spec, backdrop: null })}>Use pictures</button>
        : <button type="button" className="btn sm" onClick={onBackdrop}><Film size={14} aria-hidden="true" /> Choose clip</button>}>
      {spec.backdrop && <div className="row wrap" style={{ gap: 8 }}><span className="small">{backdrop?.name || "Library clip"}</span><button type="button" className="btn sm" onClick={onBackdrop}>Swap</button></div>}
    </EditorSection>
  );
  const subtitles = (
    <EditorSection title="Subtitles" hint="Word by word over the whole voice. Key word: Title Case, one key word per line in lime."
      action={<Switch checked={spec.captions.enabled} onChange={(enabled) => onChange({ ...spec, captions: { ...spec.captions, enabled } })} label="Show subtitles" />}>
      {spec.captions.enabled && <CaptionStylePicker label="Subtitle style" value={spec.captions.style} onChange={(style) => onChange({ ...spec, captions: { ...spec.captions, style } })} />}
    </EditorSection>
  );
  const musicSection = spec.music && (
    <EditorSection title="Music" hint="Plays under the whole voice, lowered so every word stays clear. You hear it in the made video, not in the preview."
      action={<button type="button" className="btn sm ghost" onClick={() => onChange({ ...spec, music: null })}>Remove</button>}>
      <div className="music-track">
        <PlayButton playing={audio.playing === "music"} onClick={() => audio.toggle("music", `/api/library/${spec.music!.trackId}/file`)} label={music || "the music"} />
        <span className="grow small name">{music}</span>
        <button type="button" className="btn sm" onClick={() => { audio.stop(); onMusic(); }}>Swap</button>
      </div>
      <label className="field story-volume"><span className="small">Volume: {Math.round(spec.music.volume * 100)}%</span>
        <input type="range" min={0} max={1} step={0.05} value={spec.music.volume} onChange={(e) => onChange({ ...spec, music: { ...spec.music!, volume: Number(e.target.value) } })} />
      </label>
    </EditorSection>
  );
  const plan = (
    <StoryPlan spec={spec} creditsLeft={creditsLeft} music={music} initial={initial} before={before} recordingSeconds={spec.narration.kind === "upload" ? clock.duration : undefined} />
  );
  const pickers = <>
    {picker === "library" && <LibraryPicker kind="scene" onClose={() => setPicker(null)}
      onPick={(i) => { media.remember(i.id, libraryKnown(i)); setScene({ source: "library", libraryId: i.id, assetId: undefined }); setPicker(null); }} />}
    {(picker === "image" || picker === "video") && <MediaPicker type={picker} allowUpload onClose={() => setPicker(null)}
      onPick={(a) => { media.remember(a.id, { url: a.url, kind: a.mime.startsWith("video/") ? "video" : "image", duration: a.duration, name: a.name }); setScene({ source: "own", assetId: a.id, libraryId: undefined }); setPicker(null); }} />}
  </>;
  if (phone) {
    const tools: (PhoneTool | false)[] = [
      { id: "words", name: "Words", icon: TextCursorInput, keep: true, panel: <>{inspector("words")}{phone.words}</> },
      spec.demo ? { id: "picture", name: "Steps", icon: MousePointerClick, over: demoRecorded(spec) ? undefined : "preview", panel: inspector("picture") } : { id: "picture", name: "Picture", icon: ImageIcon, panel: inspector("picture") },
      { id: "subtitles", name: "Subtitles", icon: Captions, panel: subtitles },
      { id: "sound", name: spec.demo ? "Music" : "Sound", icon: Music, panel: <>
        {!spec.demo && inspector("sound")}
        {musicSection || <EditorSection title="Music" hint="No background music." action={<button type="button" className="btn sm" onClick={onMusic}>Add music</button>} />}
        {!spec.demo && <SoundSection spec={spec} onChange={onChange} library={sounds} />}
      </> },
      !!spec.demo && { id: "app", name: "The app", icon: AppWindow, over: "all", panel: <DemoSection spec={spec} onChange={onChange} /> },
      { id: "title", name: "Title", icon: Heading, panel: titleSection },
      { id: "timing", name: "Timing", icon: AudioLines, panel: <>{tooLong}{timeline}</> },
      plain && (!!spec.presenter || avatars.length > 0) && { id: "presenter", name: "Presenter", icon: UserRound, over: "all", panel: <PresenterSection spec={spec} onChange={onChange} /> },
      !!(filmSection || backgroundSection) && { id: "background", name: filmSection ? "The film" : "Background", icon: Film, panel: filmSection || backgroundSection },
      { id: "post", name: "Post text", icon: Send, over: "all", panel: postText },
      { id: "price", name: "Price", icon: Coins, over: "all", panel: <>{tooLong}{plan}</> },
    ];
    // A scene is shown once its transition is over: the preview is what a tap on the strip asks to see.
    const sceneShown = (i: number) => {
      const seg = segments.find((x) => x.scene === i);
      return Math.min(timed[i].end - 0.05, Math.max(timed[i].start, seg?.transition ? (seg.from + seg.transition.frames) / FPS : 0) + 0.05);
    };
    return (
      <>
        <PhoneEditor frame={phone} preview={preview} player={player} selected={selected} tool={tool} onTool={setTool} tools={tools.filter((t) => !!t)}
          scenes={timed.map((s, i) => ({ start: s.start, end: s.end, thumb: thumbs[i], text: spec.scenes[i]?.text ?? "" }))}
          onSelect={(i) => { setSelected(i); player.seek(sceneShown(i)); }} />
        {pickers}
      </>
    );
  }
  return (
    <div className="story-editor">
      <div className="preview-grid story-grid">
        <div className="preview-phone">
          {preview}
          <p className="muted small story-note">{spec.demo
            ? (demoRecorded(spec) ? "The preview plays the recording with the voice and the subtitles; the music plays in the made video." : "The app is recorded when the video is made. Until then, the preview times the words from the script.")
            : film
            ? (filmClock(spec) ? "A film: the preview plays the shots with their own sound, cut where the render cuts them; the music plays in the made video." : "A film: its shots are made with the video. Until then, the preview times the lines from the script.")
            : clock.source === "estimate"
            ? "Until the voice is made, the preview times the words from the script."
            : clock.source === "recording" && !clock.said.length ? "No word timings yet: scenes are spread over the recording and no subtitles are shown." : "The preview plays the voice with the scenes, transitions and subtitles in sync; the music and sound effects play in the made video."}</p>
        </div>
        {inspector()}
      </div>
      {timeline}
      {tooLong}
      {titleSection}
      {spec.demo && <DemoSection spec={spec} onChange={onChange} />}
      {plain && <PresenterSection spec={spec} onChange={onChange} />}
      {filmSection}
      {backgroundSection}
      {subtitles}
      {musicSection}
      {/* A demo is one recording: it has no scene changes to hear. */}
      {!spec.demo && <SoundSection spec={spec} onChange={onChange} library={sounds} />}
      {plan}
      {pickers}
    </div>
  );
}

/** The selected scene: its words (key words, split), its picture (source, description, price), its way in and its sound. */
/**
 * Other ways to open the video (POST /api/story/hooks, free): three first lines from other angles, and the line there
 * was, to go back to. Shown on scene 1 of a narrated video; a film's line is said in its shot.
 */
function Openings({ spec, onPick }: { spec: StorySpec; onPick: (text: string) => void }) {
  const toast = useToast();
  const [options, setOptions] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  // The line there was when the openings were asked for.
  const [own, setOwn] = useState("");
  const current = spec.scenes[0]?.text ?? "";
  const ask = async () => {
    if (busy || !current.trim()) return;
    setBusy(true);
    try {
      const r = await post<{ hooks: string[] }>("/story/hooks", { texts: spec.scenes.map((s) => s.text).filter((t) => t.trim()), language: spec.language });
      if (!options) setOwn(current);
      setOptions(r.hooks);
    } catch (e) {
      toast(errorText(e), "bad");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="stack openings" style={{ gap: 8 }}>
      <div className="row wrap" style={{ gap: 8, alignItems: "center" }}>
        <button type="button" className="btn sm" disabled={busy || !current.trim()} onClick={() => void ask()}>
          {busy ? <span className="spinner" aria-hidden="true" /> : <Sparkles size={14} aria-hidden="true" />} {options ? "Other openings again" : "Try other openings"}
        </button>
        <span className="hint">People decide in the first two seconds. Free.</span>
      </div>
      {options && (
        <div className="stack" style={{ gap: 6 }} role="group" aria-label="Openings to choose from">
          {[...options, ...(own && !options.includes(own) ? [own] : [])].map((text) => (
            <button key={text} type="button" className="opening" aria-pressed={text === current} onClick={() => onPick(text)}>
              <span translate="no">{text}</span>
              {text === own && <span className="chip">Yours</span>}
            </button>
          ))}
          {narrationCurrent(spec) && <span className="hint">Choosing another one records the voice again (see the price).</span>}
        </div>
      )}
    </div>
  );
}
/** A part of the selected scene, for the phone's tools; without one, all of it. */
type ScenePart = "words" | "picture" | "sound";
function SceneInspector({ part, spec, index, scene, seconds, known, onChange, pick, onSplit, onMerge, onDelete, initial, before, allClips, presenter, sounds, onSpec }: {
  part?: ScenePart;
  spec: StorySpec; index: number; scene: StoryScene; seconds: number; known: Record<string, Known>; initial: boolean; before?: StorySpec;
  /** The library's sound effects; `onSpec` changes the whole video (adding a sound switches sound effects on). */
  sounds: Map<string, LibraryItem>; onSpec: (spec: StorySpec) => void;
  /** The presenter's name (shown on its scenes). */
  presenter: string;
  /** The scenes still showing an AI picture, what turning them all into AI clips costs, and doing it. */
  allClips: { count: number; credits: (quality: ClipQuality) => number; apply: (quality: ClipQuality) => void };
  onChange: (patch: Partial<StoryScene>) => void; pick: (p: "image" | "video" | "library") => void;
  onSplit: (at: number) => void; onMerge: () => void; onDelete: () => void;
}) {
  const [word, setWord] = useState<number | null>(null);
  useEffect(() => setWord(null), [index]);
  const w = textWords(scene.text), voice = spec.narration.kind === "voice";
  // Administrators can choose the clip model per scene, to compare them (FAL_CLIP_MODEL_ADMIN).
  const clipModels = useAuth().user?.clipModels ?? [];
  const isKey = (text: string) => scene.keys.some((k) => normWord(k) === normWord(text));
  // What choosing a source costs: an AI picture is part of a new video (1 credit per 5 when redone), a clip by length.
  const price = (source: SceneSource) => source === "clip" ? (scene.clipId ? 0 : clipCredits([{ seconds: scene.clipSeconds, quality: scene.clipQuality }])) : source === "image" && !scene.imageId && !initial ? `1 per ${PICTURES_PER_CREDIT}` : 0;
  // The other scenes become clips of the quality this one has (regular when it is still a picture).
  const quality: ClipQuality = scene.source === "clip" ? scene.clipQuality : "regular";
  const made = (scene.source === "image" && scene.imageId) || (scene.source === "clip" && scene.clipId);
  // The scene's first redo is free (shared/formats.ts freeRedos): the same scene, asked for again as it was.
  const was = before?.scenes[index];
  const freeRedo = !initial && !!before && !!was && !spec.product && Object.keys(before.redone ?? {}).length < FREE_REDO_SCENES && before.style === spec.style && was.description === scene.description && was.source === scene.source
    && was.clipSeconds === scene.clipSeconds && was.clipQuality === scene.clipQuality && !before.redone?.[redoKey(scene.description)];
  // A film's shot (shared/drama.ts): an acted clip that says the scene's words; other words need a new take.
  const shot = !!scene.acted, narrator = spec.narration.kind === "voice" ? spec.narration.voiceId : "";
  const taken = shot && !!scene.clipId && scene.take?.key === takeKey(scene, narrator);
  const takePrice = clipCredits([{ seconds: shot ? clipFor(shotSeconds(scene.text)) : scene.clipSeconds, quality: shot ? "high" : scene.clipQuality }]);
  // A shot of a film that keeps its narration: lip-synced to the speaker's line, or a cutaway under it.
  const dubbed = !shot && scene.source === "clip" && (!!scene.cutaway || (!!spec.film && !!scene.lipSync));
  const own = scene.assetId ? known[scene.assetId] : undefined, lib = scene.libraryId ? known[scene.libraryId] : undefined;
  // The places the writer named (videos saved before places have none); a scene set in one is drawn like its others.
  const places = spec.places ?? [], place = placeOf(places, scene.place);
  return (
    <div className="inspector stack story-inspector" aria-label={`Scene ${index + 1}`}>
      {!part && <div className="row between">
        <strong className="small">Scene {index + 1} of {spec.scenes.length}</strong>
        <span className="chip">{seconds.toFixed(1)} s</span>
      </div>}
      {(!part || part === "words") && <>
      {voice ? (
        <label className="field"><span className="small">Words (spoken)</span>
          <textarea className="textarea" rows={3} maxLength={600} value={scene.text} onChange={(e) => onChange({ text: e.target.value.replace(/\s+/g, " ") })} />
          {narrationCurrent(spec) && <span className="hint">The voice is recorded: new words record it again (see the price).</span>}
          {shot && <span className="hint">{scene.speaker ? `${scene.speaker} says this in the shot` : "Said off screen in the shot"}{taken ? `: new words make the shot again (${creditsLabel(takePrice)}).` : "."}</span>}
        </label>
      ) : <span className="small strong-label">Words (from your recording)</span>}
      {voice && index === 0 && !shot && !dubbed && <Openings spec={spec} onPick={(text) => onChange({ text, keys: scene.keys.filter((k) => textWords(text).some((w) => normWord(w) === normWord(k))) })} />}
      {voice && (
        <label className="field"><span className="small">Tone of voice</span>
          <select className="select" value={scene.tone} onChange={(e) => onChange({ tone: e.target.value as StoryScene["tone"] })}>
            <option value="">{index ? "Same as before" : "Natural"}</option>
            {voiceTones.map((t) => <option key={t} value={t}>{voiceToneNames[t]}</option>)}
          </select>
          <span className="hint">{shot ? `How the line is said.${taken ? " A new tone makes the shot again." : ""}` : `How the AI voice says this scene, and the scenes after it until another tone.${narrationCurrent(spec) ? " A new tone records the voice again." : ""}`}</span>
        </label>
      )}
      <div className="word-chips" role="group" aria-label="Words of this scene: choose one to mark it or split before it">
        {w.map((text, i) => (
          <button key={i} type="button" className={`word-chip${isKey(text) ? " key" : ""}`} aria-pressed={word === i} onClick={() => setWord(word === i ? null : i)}>{text}</button>
        ))}
      </div>
      <div className="row wrap" style={{ gap: 6 }}>
        <button type="button" className="btn sm" disabled={word === null} onClick={() => word !== null && onChange({ keys: toggleKey(scene, w[word]).keys })}>
          <Star size={14} aria-hidden="true" /> {word !== null && isKey(w[word]) ? "Not a key word" : "Key word"}
        </button>
        <button type="button" className="btn sm" disabled={!word || spec.scenes.length >= STORY_MAX_SCENES} onClick={() => word && onSplit(word)}><Scissors size={14} aria-hidden="true" /> Split here</button>
        <button type="button" className="btn sm" disabled={index >= spec.scenes.length - 1} onClick={onMerge}><Merge size={14} aria-hidden="true" /> Merge with next</button>
        {voice && <button type="button" className="btn sm ghost danger" disabled={spec.scenes.length <= 1} onClick={onDelete}><Trash2 size={14} aria-hidden="true" /> Delete</button>}
      </div>
      </>}
      {!part && <hr />}
      {(!part || part === "picture") && <>
      {/* A demo's scene shows the app: what is done on it while the words are said (shared/demo.ts). */}
      {spec.demo && (demoCardOver(spec.demo.cards, index, spec.scenes.length)
        ? <p className="notice small">The {demoCardOver(spec.demo.cards, index, spec.scenes.length) === "intro" ? "intro" : "outro"} card is on screen while these words are said, so nothing is done on the page. Change the card under The app.</p>
        : <DemoSteps url={spec.demo.url} steps={scene.steps ?? []} seconds={seconds} index={index} onChange={(steps) => onChange({ steps })} />)}
      {!spec.demo && <>
      <span className="small strong-label">Picture of scene {index + 1}</span>
      {showsPresenter(spec, index) && (
        <p className="notice small presenter-note">
          {presenter} speaks this scene on camera.{spec.presenter!.layout === "mix" ? " Choose My media or Library to show a picture of yours instead." : ""}
        </p>
      )}
      {shot && (
        <p className="notice small">
          An acted shot: the clip is made from this picture and the line is said in it{taken ? ` (${scene.take!.seconds.toFixed(1)} s)` : ""}. A take can miss a word or a face: make it again until it's right.
        </p>
      )}
      {dubbed && (
        <p className="notice small">
          {scene.cutaway
            ? "A cutaway: the clip is made from this picture without anyone speaking, and the line is heard over it."
            : `A lip-synced shot: the clip is made from this picture, with ${scene.speaker || "the speaker"}'s lips moving to the recorded line.`} Make it again until it's right.
        </p>
      )}
      {!(showsPresenter(spec, index) && spec.presenter!.layout === "full") && <>
      {!shot && !dubbed && <div className="seg small-seg story-sources" role="group" aria-label="Where the picture comes from">
        {(["image", "clip", "own", "library"] as const).map((s) => {
          const Icon = sourceIcons[s], cost = price(s);
          return (
            <button key={s} type="button" aria-pressed={scene.source === s}
              onClick={() => onChange(s === "own" || s === "library" ? { source: s } : { source: s, clipSeconds: s === "clip" ? clipFor(seconds) : scene.clipSeconds })}>
              <Icon size={14} aria-hidden="true" /> {sourceNames[s]} <small>{typeof cost === "string" ? `${cost} credits` : cost ? creditsLabel(cost) : scene.source === s && (s === "image" || s === "clip") && (scene.imageId || scene.clipId) ? "made" : s === "image" && initial ? "included" : "free"}</small>
            </button>
          );
        })}
      </div>}
      {(scene.source === "image" || scene.source === "clip") && allClips.count > (scene.source === "image" ? 1 : 0) && (
        <button type="button" className="btn sm wrap" onClick={() => allClips.apply(quality)}>
          <Film size={14} aria-hidden="true" /> {scene.source === "clip" ? `Same for the other ${allClips.count} picture scene${allClips.count === 1 ? "" : "s"}` : `AI clips for all ${allClips.count} picture scenes`}{quality === "high" ? ", high quality" : ""} · {creditsLabel(allClips.credits(quality))}
        </button>
      )}
      {(scene.source === "image" || scene.source === "clip") && (
        <>
          <label className="field"><span className="small">What the picture shows</span>
            <textarea className="textarea" rows={3} maxLength={300} value={scene.description} placeholder="A doodle of a curious octopus with three hearts"
              onChange={(e) => onChange({ description: e.target.value })} />
          </label>
          {(places.length > 0 || !!scene.place) && (
            <label className="field"><span className="small">Place</span>
              <select className="select" value={place?.label ?? scene.place ?? ""} onChange={(e) => onChange({ place: e.target.value })}>
                <option value="">No particular place</option>
                {places.map((p) => <option key={p.label} value={p.label}>{p.label.charAt(0).toUpperCase() + p.label.slice(1)}</option>)}
                {!!scene.place && !place && <option value={scene.place}>{scene.place}</option>}
              </select>
              <span className="hint">
                {place?.description ? `${place.description.replace(/([^.!?])$/, "$1.")} ` : ""}
                Scenes in the same place are drawn from one reference picture of it.{made ? " A change shows in a new picture." : ""}
              </span>
            </label>
          )}
          {scene.source === "clip" && !shot && !dubbed && (<>
            <div className="field"><span className="small">Clip quality</span>
              <div className="seg small-seg" role="group" aria-label="Clip quality">
                {clipQualities.map((q) => (
                  <button key={q} type="button" aria-pressed={scene.clipQuality === q} disabled={!!scene.clipId} onClick={() => onChange({ clipQuality: q })}>
                    {clipQualityNames[q]} · {creditsLabel(CLIP_CREDITS[q])} per {CLIP_SECONDS} s
                  </button>
                ))}
              </div>
              <span className="hint">{scene.clipQuality === "high" ? "1080p, finer motion and detail." : "720p, smooth motion; the video is still 1080p."}</span>
            </div>
            {clipModels.length > 1 && (
              <label className="field"><span className="small">Clip model <span className="muted">(administrators only)</span></span>
                <select className="select" value={scene.clipModel ?? ""} onChange={(e) => onChange({ clipModel: (e.target.value || undefined) as ClipModel | undefined, clipId: undefined })}>
                  <option value="">The default (what customers get)</option>
                  {clipModels.map((m) => <option key={m} value={m}>{clipModelNames[m]}</option>)}
                </select>
                <span className="hint">{scene.clipId ? "Choosing another model makes this clip again, at the clip's price." : "Customers don't see this; their clips use the default."}</span>
              </label>
            )}
            <div className="field"><span className="small">Clip length (made from the picture)</span>
              <div className="seg small-seg" role="group" aria-label="Clip length">
                {([5, 10] as const).map((n) => <button key={n} type="button" aria-pressed={scene.clipSeconds === n} disabled={!!scene.clipId} onClick={() => onChange({ clipSeconds: n })}>{n} s · {creditsLabel(clipCredits([{ seconds: n, quality: scene.clipQuality }]))}</button>)}
              </div>
              {seconds > scene.clipSeconds + 0.3 && <span className="hint">The scene lasts {seconds.toFixed(1)} s: the clip holds its last frame after {scene.clipSeconds} s.</span>}
            </div>
          </>)}
          {made
            ? (
              <div className="row wrap" style={{ gap: 6 }}>
                {/* The same picture, played again: another take of the clip (a film's shot says its line anew). */}
                {scene.source === "clip" && scene.clipId && (
                  <button type="button" className="btn sm" onClick={() => onChange({ clipId: undefined, take: undefined })}><Clapperboard size={14} aria-hidden="true" /> New take · {freeRedo ? "free the first time" : creditsLabel(takePrice)}</button>
                )}
                <button type="button" className="btn sm" onClick={() => onChange({ imageId: undefined, clipId: undefined, take: undefined })}>
                  <RefreshCw size={14} aria-hidden="true" /> New picture{scene.source === "clip" ? " and take" : ""} · {freeRedo ? "free the first time" : <>1 credit per {PICTURES_PER_CREDIT}{scene.source === "clip" ? ` + ${creditsLabel(takePrice)}` : ""}</>}
                </button>
                {freeRedo && <span className="hint" style={{ flexBasis: "100%" }}>If the AI got this scene wrong, make it again: a scene's first redo is free, for up to three scenes of a video. Changing its description makes a new picture at the usual price.</span>}
              </div>
            )
            : <p className="muted small">{scene.source === "clip" && scene.imageId ? `A new ${shot ? "take" : "clip"} is made from this picture when you save (${creditsLabel(takePrice)}).` : `Made when you make the video, in the ${storyStyles[spec.style].name.toLowerCase()} style${spec.subject ? ", with your main character" : ""}.`}</p>}
        </>
      )}
      {scene.source === "own" && (
        <div className="row wrap" style={{ gap: 6 }}>
          {own && <span className="small truncate" title={own.name}>{own.name}</span>}
          <button type="button" className="btn sm" onClick={() => pick("image")}><ImageIcon size={14} aria-hidden="true" /> {own?.kind === "image" ? "Change picture" : "Choose picture"}</button>
          <button type="button" className="btn sm" onClick={() => pick("video")}><Film size={14} aria-hidden="true" /> {own?.kind === "video" ? "Change video" : "Choose video"}</button>
        </div>
      )}
      {scene.source === "library" && (
        <div className="row wrap" style={{ gap: 6 }}>
          {lib && <span className="small truncate" title={lib.name}>{lib.name}</span>}
          <button type="button" className="btn sm" onClick={() => pick("library")}><Library size={14} aria-hidden="true" /> {lib ? (lib.kind === "image" ? "Change picture" : "Change clip") : "Choose clip or picture"}</button>
        </div>
      )}
      </>}
      <hr />
      <label className="field"><span className="small">Transition in</span>
        <select className="select" value={scene.transition} disabled={index === 0} onChange={(e) => onChange({ transition: e.target.value as StoryTransition })}>
          {storyTransitions.map((t) => <option key={t} value={t}>{transitionName(t)}</option>)}
        </select>
        {index === 0 && <span className="hint">The first scene starts the video.</span>}
      </label>
      </>}
      </>}
      {!spec.demo && (!part || part === "sound") && <SceneSound spec={spec} index={index} scene={scene} library={sounds} onScene={onChange} onSpec={onSpec} />}
    </div>
  );
}

/** What making the video costs, line by line, from the same rules the server charges by (shared/formats.ts). */
export function storyPrice(spec: StorySpec, initial: boolean, recordingSeconds?: number, before?: StorySpec) {
  const script = storyScript(spec.scenes);
  // What an edit makes again, less each scene's free redo (told by where it is: pendingMedia lists anew each time).
  const all = pendingMedia(spec);
  const free = new Set(initial ? [] : [...freeRedos(spec, before).media].map((m) => `${m.kind}:${m.path.join(".")}`));
  const pending = all.filter((m) => !free.has(`${m.kind}:${m.path.join(".")}`));
  const pictures = pending.filter((m) => m.kind === "image").length;
  // A demo's recording is no AI clip, and free.
  const clips = pending.filter((m) => m.kind === "clip" && !m.demo).map((m) => ({ seconds: m.oneShot ?? m.seconds ?? CLIP_SECONDS, quality: m.quality ?? "regular" }));
  const seconds = recordingSeconds ?? speechSeconds(script);
  const voiceAgain = spec.narration.kind === "voice" && !narrationCurrent(spec);
  return {
    script, pictures, clips, seconds, free: all.length - pending.length,
    presenter: spec.presenter && presenterNeeded(spec) ? presenterCredits(spokenSeconds(spec), spec.presenter.quality) : 0,
    video: initial ? videoCredits(seconds) : 0,
    voice: !initial && voiceAgain && !isFilm(spec) ? voiceCredits(script) : 0,
    redo: initial ? 0 : pictureCredits(pictures),
    clipCredits: pending.filter((m) => m.kind === "clip").reduce((n, m) => n + pendingClipCredits(m), 0),
    total: specCredits(spec, initial, recordingSeconds, before),
  };
}
function StoryPlan({ spec, creditsLeft, music, initial, recordingSeconds, before }: { spec: StorySpec; creditsLeft: number | null; music: string | null; initial: boolean; recordingSeconds?: number; before?: StorySpec }) {
  const p = storyPrice(spec, initial, recordingSeconds, before);
  const missing = spec.backdrop || spec.demo ? -1 : spec.scenes.findIndex((s) => (s.source === "image" || s.source === "clip") && !s.imageId && s.description.trim().length < 3);
  const unchosen = spec.backdrop || spec.demo ? -1 : spec.scenes.findIndex((s) => (s.source === "own" && !s.assetId) || (s.source === "library" && !s.libraryId));
  const { byId } = useVoices();
  const { byId: avatarById } = useAvatars();
  const voiceName = spec.narration.kind === "voice" ? byId((spec.narration as { voiceId: string }).voiceId)?.name ?? "" : "";
  const presenter: [string, string, number | null][] = spec.presenter ? [[
    `On-screen presenter${avatarById(spec.presenter.avatarId) ? ` · ${avatarById(spec.presenter.avatarId)!.name}` : ""}`,
    p.presenter ? `${presenterQualityInfo[spec.presenter.quality].name} quality, ${presenterLayoutInfo[spec.presenter.layout].name.toLowerCase()}` : "unchanged",
    p.presenter,
  ]] : [];
  // A film (shared/drama.ts): its clips are its shots, and it has no narration to record.
  const film = isFilm(spec), clipsRow = film ? "Shots" : "Animated scenes";
  // A demo (shared/demo.ts): the voice, and the recording of the app, made again for free whenever it changes.
  const cardCount = spec.demo?.cards ? Number(!!spec.demo.cards.intro) + Number(!!spec.demo.cards.outro) : 0;
  const recording: [string, string, number | null] = ["Recording of your app", demoRecorded(spec) ? "unchanged" : `${spec.scenes.reduce((n, s) => n + (s.steps?.length ?? 0), 0)} steps${cardCount ? `, ${cardCount} title card${cardCount === 1 ? "" : "s"}` : ""}, as long as the voice`, 0];
  // Steps that outlast their scene's words would make the picture trail the voice (the recorder refuses that).
  const over = spec.demo ? spec.scenes.findIndex((s, i) => !demoCardOver(spec.demo!.cards, i, spec.scenes.length) && (s.steps?.length ?? 0) > 0 && demoStepsSeconds(s.steps) > speechSeconds(s.text) + 2.5) : -1;
  const rows: [string, string, number | null][] = spec.demo
    ? [
      initial ? [`New video · about ${clockText(p.seconds)}`, spec.narration.kind === "voice" ? `AI voice ${voiceName}` : "your recording", p.video]
        : [`New narration${voiceName ? ` · ${voiceName}` : ""}`, p.voice ? `${p.script.length.toLocaleString(SITE.locale)} characters` : "unchanged", p.voice],
      recording,
      ["Subtitles" + (music ? ", music" : ""), "rendering", 0],
    ]
    : initial
    ? [
      [`New video · about ${clockText(p.seconds)}`, `${spec.narration.kind === "voice" ? `AI voice ${voiceName}` : "your recording"}, ${spec.backdrop ? "a background clip" : `${p.pictures} AI pictures in ${storyStyles[spec.style].name}`}`, p.video],
      [clipsRow, p.clips.length ? p.clips.map((c) => `${c.seconds} s${c.quality === "high" ? " HQ" : ""}`).join(", ") : "none", p.clipCredits],
      ...presenter,
      ["Subtitles, transitions" + (music ? ", music" : "") + (spec.sounds?.enabled ? ", sound effects" : ""), "rendering", 0],
    ]
    : [
      ...(film ? [] : [[`New narration${voiceName ? ` · ${voiceName}` : ""}`, p.voice ? `${p.script.length.toLocaleString(SITE.locale)} characters` : "unchanged", p.voice] as [string, string, number | null]]),
      [`New pictures · ${storyStyles[spec.style].name}`, p.pictures ? `${p.pictures} to make` : "none", p.redo],
      [clipsRow, p.clips.length ? p.clips.map((c) => `${c.seconds} s${c.quality === "high" ? " HQ" : ""}`).join(", ") : "none", p.clipCredits],
      ...(p.free ? [["Free redo", p.free === 1 ? "1 scene made again" : `${p.free} pictures and clips made again`, 0] as [string, string, number | null]] : []),
      ...presenter,
      ["Subtitles, transitions, timing" + (music ? ", music" : "") + (spec.sounds?.enabled ? ", sound effects" : ""), "rendering", 0],
    ];
  return (
    <EditorSection title="Plan and price" hint={initial ? `A new video costs 1 credit per started ${SECONDS_PER_CREDIT} seconds, everything included. If it fails, the credits come back.` : "Only new AI work costs credits; text, subtitles, timing, music and sound effect changes are free, and so is a scene's first redo (up to three scenes of a video)."}>
      <table className="story-plan">
        <tbody>
          {rows.map(([what, detail, credits]) => (
            <tr key={what}><th scope="row">{what}<span>{detail}</span></th><td>{credits ? creditsLabel(credits) : "Free"}</td></tr>
          ))}
        </tbody>
        <tfoot><tr><th scope="row">Total{creditsLeft !== null && <span>{creditsLabel(creditsLeft)} left</span>}</th><td>{creditsLabel(p.total)}</td></tr></tfoot>
      </table>
      {spec.narration.kind === "voice" && p.script.length > STORY_MAX_CHARS && <p className="notice bad">The script is {p.script.length.toLocaleString(SITE.locale)} characters: up to {STORY_MAX_CHARS.toLocaleString(SITE.locale)} fit in one video.</p>}
      {missing >= 0 && <p className="notice warn">Describe the picture of scene {missing + 1}.</p>}
      {over >= 0 && <p className="notice warn">The steps of scene {over + 1} take longer than its words. Give it more words or fewer steps, or the recording is refused.</p>}
      {unchosen >= 0 && <p className="notice warn">Choose the media of scene {unchosen + 1}.</p>}
      {creditsLeft !== null && p.total > creditsLeft && <p className="notice warn">This needs {creditsLabel(p.total)} and {creditsLabel(creditsLeft)} are left. Upgrade or add a credit pack.</p>}
    </EditorSection>
  );
}

/** Before the timeline: where the voice comes from, how long, which voice, the picture style and the main character. */
export type StoryInput = { mode: "voice" | "upload"; voiceId: string; seconds: number; style: StoryStyle; subject: string; script: string };
export const defaultStoryInput: StoryInput = { mode: "voice", voiceId: "george", seconds: 45, style: "doodle", subject: "", script: "" };
export function StoryInputs({ input, onInput, recording, timing, aligning, alignError, onPickRecording, onAlign, fixed = false }: {
  input: StoryInput; onInput: (input: StoryInput) => void;
  /** Editing a made video: its voiceover stays (an AI voice can change voice); no new script or recording. */
  fixed?: boolean;
  recording: { name: string; duration?: number } | null;
  timing: UploadTiming | null; aligning: boolean; alignError: string;
  onPickRecording: (type: "audio" | "video") => void; onAlign: () => void;
}) {
  const set = (patch: Partial<StoryInput>) => onInput({ ...input, ...patch });
  // A new video starts with an offered voice; a made one keeps its own.
  useOfferedVoice(input.voiceId, (voiceId) => set({ voiceId }), !fixed && input.mode === "voice");
  const words = timing?.words.length ?? 0;
  return (
    <>
      {fixed ? (
        <div className="card flat stack">
          <span className="label">Voiceover</span>
          {input.mode === "voice" ? (
            <div className="field"><span className="small">Voice <span className="muted">(a new voice is recorded again)</span></span>
              <VoiceSelect value={input.voiceId} onChange={(voiceId) => set({ voiceId })} />
            </div>
          ) : <span className="small story-file">{recording?.name || "Your recording"}{recording?.duration ? ` · ${clockText(recording.duration)}` : ""}</span>}
        </div>
      ) : <div className="card flat stack">
        <span className="label">Voiceover</span>
        <div className="seg" role="group" aria-label="Voiceover">
          <button type="button" aria-pressed={input.mode === "voice"} onClick={() => set({ mode: "voice" })}><Wand2 size={15} aria-hidden="true" /> AI voice</button>
          <button type="button" aria-pressed={input.mode === "upload"} onClick={() => set({ mode: "upload" })}><Film size={15} aria-hidden="true" /> My recording</button>
        </div>
        {input.mode === "voice" ? (
          <div className="story-voice-fields">
            <div className="field"><span className="small">Voice</span>
              <VoiceSelect value={input.voiceId} onChange={(voiceId) => set({ voiceId })} />
            </div>
            <label className="field"><span className="small">Length</span>
              <select className="select" value={input.seconds} onChange={(e) => set({ seconds: Number(e.target.value) })}>
                {storyLengths.map(([s, name]) => <option key={s} value={s}>{name}</option>)}
              </select>
            </label>
          </div>
        ) : (
          <div className="stack" style={{ gap: 8 }}>
            <div className="row between">
              {recording ? <span className="small truncate" title={recording.name}>{recording.name}{recording.duration ? ` · ${clockText(recording.duration)}` : ""}</span> : <span className="small muted">Audio or video, up to 3 minutes</span>}
              <div className="row" style={{ gap: 6 }}>
                <button type="button" className="btn sm" onClick={() => onPickRecording("audio")}>Audio</button>
                <button type="button" className="btn sm" onClick={() => onPickRecording("video")}>Video</button>
              </div>
            </div>
            {recording && (
              <p className="small muted" aria-live="polite">
                {timing?.source === "script" ? `${words} words timed to your script.`
                  : words ? `${words} words found in the recording.`
                    : timing?.speech === "pending" ? "Listening for the words…" : timing ? "No words found yet: paste the script below to time it." : "Reading the recording…"}
              </p>
            )}
            <label className="field"><span className="small">Exact script <span className="muted">(optional, for exact timing)</span></span>
              <textarea className="textarea" rows={3} maxLength={STORY_MAX_CHARS * 2} value={input.script} placeholder="Paste exactly what is said" onChange={(e) => set({ script: e.target.value })} />
            </label>
            <button type="button" className="btn sm" disabled={!recording || !input.script.trim() || aligning} onClick={onAlign}>
              {aligning ? <span className="spinner" aria-hidden="true" /> : <Scissors size={14} aria-hidden="true" />} Match to the script (free)
            </button>
            {alignError && <p className="notice bad small">{alignError}</p>}
          </div>
        )}
      </div>}
      <div className="card flat stack">
        <span className="label">Picture style</span>
        <StoryStylePicker value={input.style} onChange={(style) => set({ style })} />
        <p className="muted small">{storyStyles[input.style].short}: used for every scene, so the video looks drawn by one hand.</p>
      </div>
      <label className="card flat field"><span>Main character <span className="muted small">(optional)</span></span>
        <input className="input" maxLength={300} value={input.subject} placeholder="A curious orange octopus with big round eyes" onChange={(e) => set({ subject: e.target.value })} />
        <span className="hint">Described the same way in every picture. Leave empty and the writer suggests one when it fits.</span>
      </label>
    </>
  );
}
