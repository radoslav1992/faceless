import { captionAss, emptyAss, withItems, withWatermark } from "./caption-ass";
import { ONE_SHOT_SOUND, oneShotOf } from "../shared/ad";
import { DEMO_SOUND } from "../shared/demo";
import { styledCaptions, type CaptionWord } from "../shared/captions";
import { overlayItems, revealSeconds, type TextLook } from "../shared/overlay";
import { motionFor } from "../shared/layers";
import { FPS, storySegments, storyTiming, type StoryScene } from "../shared/story";
import { FRAME, type ComposePayload, type ComposeSegment } from "../shared/render";
import { playedSounds, presenterCurrent, showsPresenter, trackKey, type HighlightSpec, type Spec, type StorySpec } from "../shared/formats";
import { MAX_SOUNDS, SCENE_SOUND_TAIL, SOUND_MAX_SECONDS, WHOOSH_LEAD, WHOOSH_MAX_SECONDS } from "../shared/sounds";
import { cutWords, keptDuration, snapCutTime, windowCuts } from "../shared/cuts";
import { graphicScenes } from "../shared/graphics";
import { clipWords } from "../shared/speech";
import { trackWindow } from "../shared/track";
import { paneWindow, placedPanes, splitHeights } from "../shared/highlights";
import { FILM_AMBIENCE } from "../shared/film";

// A video's spec → the renderer payload. Pure: every referenced file is resolved beforehand (R2 key, length) and
// inputs are R2 keys here; the workflow turns them into capability links. Times are seconds on the output clock.

/**
 * A resolved file: its R2 key, what it is, its length, its picture size, whether it is AI-made, and (a clip's video)
 * the words said in it, on its own clock.
 */
export type Media = { key: string; kind: "image" | "video" | "audio"; duration: number; ai?: boolean; width?: number; height?: number; words?: CaptionWord[] };
export type PlanContext = {
  /** Media by asset ID or library ID. */
  media: Record<string, Media>;
  /**
   * The voiceover (the AI voice or the owner's recording) and its words on its clock. A film (shared/drama.ts) has no
   * recording (`key` null): its words are said in its clips, and `cuts` is where each shot starts.
   */
  narration?: { key: string | null; duration: number; words: CaptionWord[]; cuts?: number[] };
  /** A small mark in the corner of every video (the free trial's), or empty. */
  watermark: string;
};
export type Plan = { compose: Omit<ComposePayload, "id" | "urls"> & { keys: string[] } };

const { width: W, height: H } = FRAME;
const MAX_SECONDS = 180;
const round = (n: number) => Math.round(n * 100) / 100;

class Inputs {
  keys: string[] = [];
  add(key: string) {
    const i = this.keys.indexOf(key);
    if (i >= 0) return i;
    this.keys.push(key);
    return this.keys.length - 1;
  }
}
function need(ctx: PlanContext, id: string | undefined): Media {
  const m = id ? ctx.media[id] : undefined;
  if (!m) throw new Error("MEDIA_INPUT");
  return m;
}
/**
 * A clip under the whole `duration`: one segment that starts the clip again from its beginning while it is shorter
 * (the renderer's `loop`), so it covers every second of the voice with no tiny last piece and no cap on repeats.
 */
function fillWithClip(input: number, clip: number, duration: number, audio = 0): ComposeSegment[] {
  return [{ kind: "video", input, trim: 0, duration, audio, ...(clip < duration && { loop: true }) }];
}
/** On-screen text shown from `from` to `to`; its entrance animation starts at `from`. */
function text(ass: string, value: string, look: TextLook, from: number, to: number) {
  return value.trim() && to > from ? withItems(ass, overlayItems(value, look, W, H, { start: from, end: to }), from, to) : ass;
}
/** The output's length: the segments less the overlaps of their transitions. */
const total = (segments: ComposeSegment[]) => round(segments.reduce((n, s) => n + s.duration - (s.transition?.duration ?? 0), 0));
/**
 * A scene's picture for `seconds` (its segment, transitions included): its AI clip, or its AI picture moving slowly,
 * or the owner's image or video, or a library clip or picture. A clip shorter than its scene loops, except AI clips
 * (made for the scene, they hold their last frame for the moment of a transition).
 */
/**
 * `film`: a cinematic video (shared/film.ts), whose AI clips play their own ambient sound quietly under the voice. A
 * lip-synced clip (shared/drama.ts) is always silent: its sound is the voice already playing. A film's shot plays its
 * take: the clip from where its line starts, at full volume (its sound is the scene's voice). A cutaway is silent
 * like the lip-synced shots around it, so the room's sound does not come and go from cut to cut.
 */
function sceneSegment(ctx: PlanContext, inputs: Inputs, scene: StoryScene, seconds: number, n: number, film = false): ComposeSegment {
  const id = scene.source === "clip" ? scene.clipId || scene.imageId : scene.source === "image" ? scene.imageId : scene.source === "own" ? scene.assetId : scene.libraryId;
  const m = need(ctx, id);
  if (m.kind === "image") return { kind: "image", input: inputs.add(m.key), duration: seconds, motion: motionFor(n) };
  if (m.kind !== "video") throw new Error("MEDIA_INPUT");
  if (scene.acted && scene.clipId) return { kind: "video", input: inputs.add(m.key), trim: round(scene.take?.trim ?? 0), duration: seconds, audio: 1 };
  const loop = scene.source !== "clip" && m.duration > 0.5 && m.duration < seconds - 1;
  return { kind: "video", input: inputs.add(m.key), trim: 0, duration: seconds, audio: film && scene.source === "clip" && !scene.lipSync && !scene.cutaway ? FILM_AMBIENCE : 0, ...(loop && { loop }) };
}

/**
 * Sound effects (shared/sounds.ts) on the output clock, for scenes shown from `start` to `end`: the whoosh starting just
 * before every scene change the picture shows (`changes`; not under one background clip), and each scene's own sound
 * from its start until a moment after its end (or its own end).
 */
function soundEffects(spec: StorySpec, ctx: PlanContext, inputs: Inputs, shown: { scene: number; start: number; end: number }[], changes: boolean, d: number) {
  const played = playedSounds(spec);
  const volume = spec.sounds?.volume ?? 0;
  if (!volume) return [];
  const audio = (id: string) => {
    const m = need(ctx, id);
    if (m.kind !== "audio") throw new Error("MEDIA_INPUT");
    return m;
  };
  const whoosh = changes && played.transitionId ? audio(played.transitionId) : null;
  const out: NonNullable<ComposePayload["sounds"]> = [];
  const place = (m: Media, start: number, seconds: number) => {
    const duration = round(Math.min(seconds, m.duration > 0 ? m.duration : seconds, SOUND_MAX_SECONDS, d - start));
    if (duration >= 0.05) out.push({ input: inputs.add(m.key), start: round(start), duration, volume });
  };
  for (const [k, s] of shown.entries()) {
    if (whoosh && k > 0) place(whoosh, Math.max(0, s.start - WHOOSH_LEAD), WHOOSH_MAX_SECONDS);
    const id = played.scenes[s.scene];
    if (id) place(audio(id), s.start, s.end - s.start + SCENE_SOUND_TAIL);
  }
  return out.slice(0, MAX_SOUNDS);
}

/**
 * How long scene `n` is on screen in a narrated video's render (half of each transition beside it included), in
 * seconds; null when it is not shown on its own (one background clip under the whole voice, or squeezed out).
 */
export function sceneOnScreen(spec: StorySpec, narration: { duration: number; words: CaptionWord[]; cuts?: number[] }, n: number): number | null {
  if (spec.backdrop) return null;
  const timing = storyTiming(spec.scenes, narration.words, Math.min(MAX_SECONDS, narration.duration), narration.cuts);
  const part = storySegments(timing, spec.scenes.map((s) => s.transition)).find((p) => p.scene === n);
  return part ? part.frames / FPS : null;
}

/**
 * A narrated video: a picture per scene (or its presenter speaking) on the voiceover's clock with a transition centred
 * on every scene edge (the segments overlap by them, so they add up to the voice exactly) — or one background clip
 * looping under the whole voice — the voice as one track, subtitles over it all, music and sound effects under it, and
 * the headline on top. A film (shared/drama.ts) is its shots one after another, each with its own sound, on the clock
 * its takes give.
 */
export function planRender(spec: Spec, ctx: PlanContext): Plan {
  return spec.format === "highlight" ? planHighlight(spec, ctx) : planStory(spec, ctx);
}
function planStory(spec: StorySpec, ctx: PlanContext): Plan {
  const inputs = new Inputs();
  const narration = ctx.narration;
  if (!narration) throw new Error("MEDIA_INPUT");
  if (narration.duration > MAX_SECONDS + 0.5) throw new Error("MEDIA_TOO_LONG");
  const timing = storyTiming(spec.scenes, narration.words, Math.min(MAX_SECONDS, narration.duration), narration.cuts);
  const d = timing.frames / FPS;
  let segments: ComposeSegment[];
  // Where each scene is shown on the output clock (a scene squeezed out of the pictures is left out).
  let onScreen: { scene: number; start: number; end: number }[];
  if (spec.backdrop) {
    onScreen = timing.scenes.map((s) => ({ scene: s.index, start: s.startFrame / FPS, end: s.endFrame / FPS }));
    const clip = need(ctx, spec.backdrop.assetId || spec.backdrop.libraryId);
    if (clip.kind === "image") segments = [{ kind: "image", input: inputs.add(clip.key), duration: round(d), motion: motionFor(0) }];
    // An ad filmed in one shot (shared/ad.ts) plays its clip's own sound under the voice, and a demo (shared/demo.ts)
    // its recording's keys and clicks; any other background clip is silent.
    else if (clip.kind === "video") segments = fillWithClip(inputs.add(clip.key), clip.duration, round(d), oneShotOf(spec.product?.model) && spec.backdrop.assetId ? ONE_SHOT_SOUND : spec.demo && spec.backdrop.assetId ? DEMO_SOUND : 0);
    else throw new Error("MEDIA_INPUT");
  } else {
    const parts = storySegments(timing, spec.scenes.map((s) => s.transition));
    const starts = parts.map((part) => (part.from + (part.transition?.frames ?? 0) / 2) / FPS);
    onScreen = parts.map((part, k) => ({ scene: part.scene, start: starts[k], end: starts[k + 1] ?? d }));
    // The presenter's scenes show its video at the same moment of the voice it speaks (a segment starts on the output
    // clock where it starts in the voice), so the lips stay in time; it is cropped to the frame.
    const shown = parts.filter((part) => showsPresenter(spec, part.scene));
    if (shown.length && !presenterCurrent(spec)) throw new Error("MEDIA_INPUT");
    const presenter = shown.length ? need(ctx, spec.presented?.assetId) : null;
    if (presenter && presenter.kind !== "video") throw new Error("MEDIA_INPUT");
    segments = parts.map((part) => {
      const seconds = part.frames / FPS;
      const segment: ComposeSegment = presenter && showsPresenter(spec, part.scene)
        ? { kind: "video", input: inputs.add(presenter.key), trim: round(part.from / FPS), duration: seconds, audio: 0 }
        : sceneSegment(ctx, inputs, spec.scenes[part.scene], seconds, part.scene, !!spec.film);
      return part.transition ? { ...segment, transition: { kind: part.transition.kind, duration: part.transition.frames / FPS } } : segment;
    });
  }
  // A film has no voice track: every shot plays its own sound.
  const voice: ComposePayload["voice"] = narration.key ? { input: inputs.add(narration.key), start: 0, volume: 1 } : null;
  // Subtitles only from real word timings (never from estimates); with a headline on top they stay at the bottom.
  let ass = spec.captions.enabled && narration.words.length ? captionAss(styledCaptions(timing.words, spec.captions.style)) : emptyAss(W, H);
  const headline = spec.headline;
  const until = headline ? (headline.seconds > 0 ? Math.min(d, headline.seconds) : d) : 0;
  if (headline) ass = text(ass, headline.text, headline.look, 0, until);
  // The cover: the first picture once the first words (and the headline) are on screen.
  const first = timing.words[Math.min(timing.words.length - 1, 3)];
  let coverAt = Math.max(0.3, Math.min((first?.end ?? 1) + 0.1, spec.backdrop ? d - 0.2 : timing.scenes[0].end - 0.2));
  if (headline) coverAt = Math.max(coverAt, Math.min(until - 0.1, revealSeconds(headline.text, headline.look, W, H, until) + 0.05));
  const length = total(segments);
  if (length > MAX_SECONDS + 0.5) throw new Error("MEDIA_TOO_LONG");
  const track = spec.music, id = track?.trackId || track?.assetId;
  const music = track && id ? { input: inputs.add(need(ctx, id).key), volume: track.volume, duck: [[0, d]] as [number, number][] } : null;
  // A cinematic video cuts in silence: no whoosh on its scene changes (the scenes' own sounds stay).
  const sounds = soundEffects(spec, ctx, inputs, onScreen, !spec.backdrop && !spec.film, length);
  // Marked as AI-made when its voice, or any picture, clip, track or sound in it, is (EU AI Act Art. 50, platform AI labels).
  const synthetic = spec.narration.kind === "voice" || Object.values(ctx.media).some((m) => m.ai && inputs.keys.includes(m.key));
  return {
    compose: {
      operation: "compose", width: W, height: H, segments, voice, music, ...(sounds.length && { sounds }), overlay: null,
      ass: ctx.watermark ? withWatermark(ass, ctx.watermark, W, H) : ass, coverAt: Math.min(coverAt, Math.max(0, length - 0.1)), synthetic, keys: inputs.keys,
      // An ad (shared/ad.ts) is cut like a film but keeps its product's colours: no grade, vignette or grain.
      ...(spec.film && !spec.backdrop && !spec.product && { look: "film" as const }),
    },
  };
}

/**
 * A clip of a long video: its moment with long pauses (and fillers) cut out, framed in its layout — following the
 * speaker, a fixed crop, the whole picture over a blur, or two windows stacked — with its own sound, captions of what
 * is said (the same words and cuts the editor previews), the hook title on top and music under it. Nothing in it is
 * AI-made.
 */
function planHighlight(spec: HighlightSpec, ctx: PlanContext): Plan {
  const inputs = new Inputs();
  const video = need(ctx, spec.source.assetId);
  if (video.kind !== "video") throw new Error("MEDIA_INPUT");
  const start = Math.min(spec.source.start, Math.max(0, video.duration - 1));
  const window = round(Math.max(1, Math.min(spec.source.end, video.duration || spec.source.end) - start));
  const words = video.words || [];
  const keep = spec.cuts.enabled && words.length ? windowCuts(words, start, window, { maxPause: 0.6, fillers: spec.cuts.fillers }) : null;
  const d = keep ? keptDuration(keep, window) : window;
  if (d > MAX_SECONDS + 0.5) throw new Error("MEDIA_TOO_LONG");
  const segment: ComposeSegment = { kind: "video", input: inputs.add(video.key), trim: start, duration: d, audio: 1, ...(keep && { keep }) };
  const tracked = spec.tracked?.key === trackKey(spec) ? spec.tracked.track : null;
  const sourceW = video.width || 1920, sourceH = video.height || 1080;
  const layout = spec.layout;
  if (layout.kind === "follow") {
    const path = trackWindow(tracked?.points, start, window);
    if (path.length) segment.follow = path;
  } else if (layout.kind === "fit") {
    segment.fit = "contain";
  } else if (layout.kind === "crop") {
    segment.panes = [{ ...paneWindow(layout.pane, sourceW, sourceH, W, H), height: H }];
  } else {
    const heights = splitHeights(layout.ratio, H);
    segment.panes = placedPanes(layout, tracked?.faces).map((pane, k) => ({ ...paneWindow(pane, sourceW, sourceH, W, heights[k]), height: heights[k] }));
  }
  // Captions only from the transcript's real word timings, cut like the picture.
  const spoken = cutWords(clipWords(words, start, window, 0), keep);
  let ass = spec.captions.enabled && spoken.length ? captionAss(styledCaptions(spoken, spec.captions.style, spec.captions.position)) : emptyAss(W, H);
  // Explainer graphics, each where it is said: the source's clock through the same cuts, under the captions.
  if (spec.graphics?.items.length) {
    const time = (t: number) => (t < start - 0.01 || t > start + window + 0.01 ? null : snapCutTime(Math.min(window, Math.max(0, t - start)), keep));
    for (const scene of graphicScenes(spec.graphics, W, H, time, d)) ass = withItems(ass, scene.items, scene.start, scene.end);
  }
  const headline = spec.headline;
  const until = headline ? (headline.seconds > 0 ? Math.min(d, headline.seconds) : d) : 0;
  if (headline) ass = text(ass, headline.text, headline.look, 0, until);
  let coverAt = Math.min(1.2, d / 2);
  if (headline) coverAt = Math.max(coverAt, Math.min(until - 0.1, revealSeconds(headline.text, headline.look, W, H, until) + 0.05));
  const track = spec.music, id = track?.trackId || track?.assetId;
  const music = track && id ? { input: inputs.add(need(ctx, id).key), volume: track.volume, duck: [[0, d]] as [number, number][] } : null;
  return {
    compose: {
      operation: "compose", width: W, height: H, segments: [segment], voice: null, music, overlay: null,
      // The owner's own video: AI-made only through a library track marked as made with AI.
      ass: ctx.watermark ? withWatermark(ass, ctx.watermark, W, H) : ass, coverAt: Math.min(coverAt, Math.max(0, d - 0.1)),
      synthetic: Object.values(ctx.media).some((m) => m.ai && inputs.keys.includes(m.key)), keys: inputs.keys,
    },
  };
}
