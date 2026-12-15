import { SITE } from "./site";
import { z } from "zod";
import { captionStyles, MAX_WORD_CHARS, type CaptionStyle } from "./captions";
import { clipCredits, highlightCredits, pictureCredits, presenterCredits, speechSeconds, videoCredits, voiceCredits, type ClipModel, type ClipQuality } from "./credits";
import { presenterScene, presenterSchema } from "./presenter";
import { defaultLook, textLookSchema } from "./overlay";
import { videoKinds } from "./templates";
import { HIGHLIGHT_MAX_SECONDS, HIGHLIGHT_MIN_SECONDS, layoutSchema } from "./highlights";
import { graphicsSchema } from "./graphics";
import { LONG_VIDEO_SECONDS } from "./speech";
import { trackSchema } from "./track";
import { SOUND_VOLUME } from "./sounds";
import { filmClipPrompt, filmStill } from "./film";
import { PEOPLE_STILL, peopleSchema } from "./people";
import { adClipPrompt, adStill, AD_CLIP_QUALITY, oneShotCredits, oneShotOf, oneShotPrompt, oneShotSeconds, productSchema } from "./ad";
import { acted, cutawayPrompt, filmTiming, lipSyncPrompt, shotPrompt, shotSeconds, shotStill, takeKey } from "./drama";
import { languageName } from "./series";
import { demoSchema } from "./demo";
import {
  characterSheetPrompt, clipFor, clipPrompt, estimatedTimings, fingerprint, masterShotPrompt, narrationKey, narrationSchema, narrationVoice, placeKey, placeOf, placeSchema, placeSheetPrompt, scenePrompt, storySceneSchema, storyScript, storyStyleIds, storyTiming, textWords, STORY_MAX_CHARS, STORY_MAX_PLACES, STORY_MAX_SCENES, voicedScript, type StoryStyle,
} from "./story";

// The editable description ("spec") of a video, one of two formats:
// - "story": a narrated video (shared/story.ts) whose scenes reference media by ID (the owner's uploads, the shared
//   library, AI pictures and clips once made) or ask for AI media with a description;
// - "highlight": a clip of one of the owner's long videos (shared/highlights.ts), cut, framed and captioned.
// The server owns `generated` (a story's recorded voice and its word timings), `presented` (its presenter's video),
// `tracked` (where a clip's people are) and `paid` (the moment a clip was last paid for): an edit from the browser never
// sets them.

const uuid = z.uuid();
/** A library track or an own upload (audio), at a volume. */
export const musicSchema = z
  .object({ trackId: uuid.optional(), assetId: uuid.optional(), volume: z.number().min(0).max(1).default(0.25) })
  .refine((m) => !!m.trackId !== !!m.assetId, "Choose one track.")
  .nullable()
  .default(null);
export type Music = z.infer<typeof musicSchema>;

const hashtag = z.string().trim().regex(/^#?[\p{L}\p{N}_]{1,60}$/u).transform((t) => (t.startsWith("#") ? t : `#${t}`));
const generatedVoice = z.object({
  /** What the voice was made from; a change asks for a new (paid) recording. */
  key: z.string().max(200),
  voiceAssetId: uuid.optional(),
  // A word is cut to MAX_WORD_CHARS rather than refused: a video saved with a longer one (a URL in a scene) before the
  // voice's words were cut would otherwise never validate again, and every run of it would fail. No word is longer
  // than the longest script.
  words: z.array(z.object({ text: z.string().max(STORY_MAX_CHARS * 2).transform((t) => t.slice(0, MAX_WORD_CHARS)), start: z.number(), end: z.number() })).max(2000).default([]),
});
export type Generated = z.infer<typeof generatedVoice>;

/**
 * A narrated video: the voiceover, its scenes (words, picture, transition) in one picture style with one recurring
 * subject, subtitles over the whole voice and music under it. `generated` is the AI voice once recorded.
 */
/** On-screen title over the top of the video: a POV line, a character's name, a storytime question. */
export const headlineSchema = z.object({
  text: z.string().trim().min(1).max(140),
  look: textLookSchema.default({ ...defaultLook(), position: "top", background: "#ffffff", color: "#111111", stroke: 0 }),
  /** Seconds it stays (0: the whole video). */
  seconds: z.number().min(0).max(180).default(0),
});
export type Headline = z.infer<typeof headlineSchema>;
/**
 * Sound effects (shared/sounds.ts): a library sound on every scene change (`transitionId`, a whoosh) and the scenes'
 * own sounds (a scene's `soundId`), at one volume; switched off, they are kept but not played. A video without it
 * (made before sound effects) has none.
 */
export const soundsSchema = z.object({
  enabled: z.boolean().default(true),
  volume: z.number().min(0).max(1).default(SOUND_VOLUME),
  transitionId: uuid.optional(),
});
export type Sounds = z.infer<typeof soundsSchema>;
/** The sound effects a story plays: none while they are switched off. */
export const playedSounds = (spec: Pick<StorySpec, "sounds" | "scenes">) =>
  spec.sounds?.enabled ? { transitionId: spec.sounds.transitionId, scenes: spec.scenes.map((s) => s.soundId) } : { transitionId: undefined, scenes: spec.scenes.map(() => undefined) };
/** One clip (the owner's video or a library clip) that loops behind the whole video instead of a picture per scene. */
export const backdropSchema = z.object({ libraryId: uuid.optional(), assetId: uuid.optional() })
  .refine((b) => !!b.libraryId !== !!b.assetId, "Choose one background clip.");
export type Backdrop = z.infer<typeof backdropSchema>;

export const storySpec = z.object({
  format: z.literal("story").default("story"),
  /** The video type it was made as (shared/templates.ts). */
  kind: z.enum(videoKinds).default("story"),
  narration: narrationSchema,
  /** The narration's language (ISO 639-1), read by the AI voice. */
  language: z.string().regex(/^[a-z]{2,3}$/).default(SITE.narration),
  scenes: z.array(storySceneSchema).min(1).max(STORY_MAX_SCENES)
    .refine((scenes) => storyScript(scenes).length <= STORY_MAX_CHARS * 2, "The script is too long for one video.")
    // A film (shared/drama.ts) is acted from its first shot to its last: its sound is its clips', with no narration to fall back on.
    .refine((scenes) => !scenes.some((s) => s.acted) || scenes.every((s) => s.acted && s.source === "clip"), "Every scene of a film is an acted shot."),
  style: z.enum(storyStyleIds as [StoryStyle, ...StoryStyle[]]).default("doodle"),
  /** One description of the recurring subject or character, repeated in every scene's picture prompt. */
  subject: z.string().trim().max(300).default(""),
  /** The world of the whole video (place and era, time of day, light, colours), repeated in every picture prompt. */
  look: z.string().trim().max(300).default(""),
  /** The places scenes are set in (by `place`), each described once; labels differ. */
  places: z.array(placeSchema).max(STORY_MAX_PLACES).default([])
    .refine((places) => new Set(places.map((p) => placeKey(p.label))).size === places.length, "Give each place its own name."),
  captions: z.object({ enabled: z.boolean().default(true), style: z.enum(captionStyles).default("keyword" satisfies CaptionStyle) }).default({ enabled: true, style: "keyword" }),
  headline: headlineSchema.nullable().default(null),
  backdrop: backdropSchema.nullable().default(null),
  music: musicSchema,
  sounds: soundsSchema.optional(),
  /** An on-screen presenter speaking the AI voice (shared/presenter.ts); needs the AI voice and no background clip. */
  presenter: presenterSchema.nullable().default(null),
  generated: generatedVoice.optional(),
  /**
   * The scenes whose free redo was given (freeRedos), by their description's key, with what it made again. Kept by
   * the server: the browser never sets it.
   */
  redone: z.record(z.string().max(40), z.array(z.enum(["image", "clip"])).max(2)).optional(),
  /**
   * The video this one is a translation of (translatable, server/translate.ts): the same pictures and clips with the
   * words in another language. It was never a new video, so it is priced as an edit even before it is first made
   * (specCredits). Kept by the server: the browser never sets it.
   */
  translationOf: uuid.optional(),
  /** Server-owned: the presenter's video, made for `key` (presenterKey: the avatar, its quality and the words) from the recording `voiceAssetId`. */
  presented: z.object({ key: z.string().max(300), assetId: uuid, voiceAssetId: uuid }).optional(),
  /** Post text (TikTok description, Instagram caption, YouTube description). */
  caption: z.string().trim().max(2200).default(""),
  hashtags: z.array(hashtag).max(15).default([]),
  /** YouTube title (and the video's name in the app). */
  title: z.string().trim().max(100).default(""),
  /** Short topic label, e.g. "The octopus heart". */
  topic: z.string().trim().max(60).default(""),
  /** A cinematic video (shared/film.ts; administrators only, server/videos.ts): film framing and sound, a film look. */
  film: z.literal(true).optional(),
  /** A product ad (shared/ad.ts; administrators only, server/videos.ts): the owner's photos of the product its shots are filmed from. */
  product: productSchema.optional(),
  /** Photos of the people the video is for (shared/people.ts): its pictures show them. A test, for administrators. */
  people: peopleSchema.optional(),
  /** A product demo (shared/demo.ts; administrators only, server/videos.ts): the web app its scenes' steps are recorded on. */
  demo: demoSchema.optional(),
  /**
   * An episode of a drama (shared/drama.ts): its number in the season, the season's length, and what happens in it,
   * which the writer of the next episode reads. Set when the episode is written.
   */
  episode: z.object({ n: z.number().int().min(1).max(999), of: z.number().int().min(1).max(999), summary: z.string().trim().max(600).default("") }).optional(),
})
  // An ad is its kind and its product's photos together: put together like a cinematic video, without a background clip or a presenter.
  .refine((s) => (s.kind === "ad") === !!s.product, "A product ad needs photos of the product.")
  // A demo is its kind and its app's address together; its picture is the recording alone, kept as its background clip.
  .refine((s) => (s.kind === "demo") === !!s.demo, "A product demo needs the address of the app.")
  .refine((s) => !s.demo || (!s.presenter && !s.film && !s.product && !s.people && !s.backdrop?.libraryId && s.scenes.every((x) => !x.acted && !x.lipSync && !x.cutaway)), "A product demo shows the recording of the app alone.")
  // Filmed shot by shot, or in one shot: then the one clip is its background clip, a file of the owner's made with the video.
  // The people of a video are in its pictures: not an ad's (its photos are its product's), nor behind a background clip.
  .refine((s) => !s.people || (!s.product && !s.backdrop), "Photos of people go with a video of pictures.")
  .refine((s) => !s.product || (!s.presenter && (oneShotOf(s.product.model) ? !s.backdrop?.libraryId : !!s.film && !s.backdrop)), "A product ad is made of filmed shots.");
export type StorySpec = z.infer<typeof storySpec>;

/** A clip: seconds `start` to `end` of one of the owner's (long) videos. */
export const highlightSourceSchema = z.object({
  assetId: uuid,
  start: z.number().min(0).max(LONG_VIDEO_SECONDS),
  end: z.number().min(0).max(LONG_VIDEO_SECONDS),
}).refine((s) => s.end - s.start >= HIGHLIGHT_MIN_SECONDS - 0.01 && s.end - s.start <= HIGHLIGHT_MAX_SECONDS + 0.01,
  `A clip lasts ${HIGHLIGHT_MIN_SECONDS} seconds to ${HIGHLIGHT_MAX_SECONDS / 60} minutes.`);
export const highlightSpec = z.object({
  format: z.literal("highlight"),
  kind: z.literal("highlight").default("highlight"),
  source: highlightSourceSchema,
  /** Instant cuts (shared/cuts.ts): long pauses, and filler sounds with `fillers`, are cut out. */
  cuts: z.object({ enabled: z.boolean().default(true), fillers: z.boolean().default(true) }).default({ enabled: true, fillers: true }),
  layout: layoutSchema.default({ kind: "follow" }),
  /** Captions of what is said (the video's transcript), in one of the styles. */
  captions: z.object({
    enabled: z.boolean().default(true),
    style: z.enum(captionStyles).default("bold" satisfies CaptionStyle),
    position: z.enum(["bottom", "middle", "top"]).default("bottom"),
  }).default({ enabled: true, style: "bold", position: "bottom" }),
  /** The hook title over the first seconds (or the whole clip). */
  headline: headlineSchema.nullable().default(null),
  /** Explainer graphics over the talk (shared/graphics.ts): a title card, step labels, lists and key terms, on the source's clock. */
  graphics: graphicsSchema.nullable().default(null),
  music: musicSchema,
  /** What the writer said of the moment when it was found (shown with the clip; never rendered). */
  moment: z.object({ score: z.number().int().min(0).max(99), why: z.string().trim().max(200).default("") }).nullable().default(null),
  /** Server-owned: where the people are in this moment (measured when it is made), for `key` = trackKey. */
  tracked: z.object({ key: z.string().max(200), track: trackSchema }).optional(),
  /**
   * Server-owned: the moment the clip was last paid for, recorded when the run that charged for it made it. Edits are
   * priced against it (specCredits), never against the edit before, so small steps cost what one jump does.
   */
  paid: z.object({ assetId: uuid, start: z.number().min(0), end: z.number().min(0) }).optional(),
  caption: z.string().trim().max(2200).default(""),
  hashtags: z.array(hashtag).max(15).default([]),
  title: z.string().trim().max(100).default(""),
  topic: z.string().trim().max(60).default(""),
});
export type HighlightSpec = z.infer<typeof highlightSpec>;

/** Either format; a spec without one is a story (videos saved before clips existed). */
export const specSchema = z.discriminatedUnion("format", [storySpec, highlightSpec]);
export type Spec = StorySpec | HighlightSpec;
export const isHighlight = (spec: Spec): spec is HighlightSpec => spec.format === "highlight";
/** The speaker tracker's version: a better tracker measures every clip again the next time it is made. */
export const TRACKER = 2;
/** The moment a clip's people were measured for, by this tracker: a new moment (or tracker) needs a new measurement. */
export const trackKey = (spec: HighlightSpec) => `${spec.source.assetId}:${spec.source.start}:${spec.source.end}@${TRACKER}`;
/** How much of moment `b` lies inside moment `a` (0–1), for re-pricing a moved clip. */
export function momentOverlap(a: { start: number; end: number }, b: { start: number; end: number }) {
  return Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start)) / Math.max(0.01, b.end - b.start);
}
/** The moment a clip was last paid for: `paid`, or its own moment for a clip saved before that was kept. */
export const paidMoment = (spec: HighlightSpec) => {
  const { assetId, start, end } = spec.paid ?? spec.source;
  return { assetId, start, end };
};

/**
 * A film (shared/drama.ts): every scene an acted shot, so the video's sound is its clips' and no narration is recorded
 * for it. Never with a background clip, a presenter or the owner's recording (server/videos.ts refuses those).
 */
export const isFilm = (spec: StorySpec) => spec.narration.kind === "voice" && !spec.backdrop && !spec.presenter && acted(spec.scenes);
/**
 * A film of shots (shared/drama.ts), whoever speaks in it: every scene a shot of its own, acted, lip-synced or a
 * cutaway. Its pictures are drawn from master shots of its places, with the speaker's face in view.
 */
export const isShotFilm = (spec: StorySpec) => !!spec.film && !spec.backdrop && spec.scenes.every((s) => s.source === "clip" && (!!s.acted || !!s.lipSync || !!s.cutaway));
/**
 * What a demo's recording is made from (shared/demo.ts): the app's address, the voice and every scene's words and
 * steps. The words give the clock the steps run on, so new words need a new recording as much as new steps do.
 */
export const demoKey = (spec: StorySpec) => `demo:${fingerprint(JSON.stringify([
  spec.demo?.url ?? "", spec.narration.kind === "voice" ? spec.narration.voiceId : spec.narration.assetId, spec.scenes.map((s) => [s.text, s.tone, s.steps ?? []]),
  // Its title cards are drawn into it.
  spec.demo?.cards ?? null,
]))}`;
/** Whether a demo has the recording of its current words and steps (none is made again). */
export const demoRecorded = (spec: StorySpec) => !!spec.demo && !!spec.backdrop?.assetId && spec.demo.recorded === demoKey(spec);
/** A film's clock once every shot has its take (null before, and for any other video). */
export const filmClock = (spec: StorySpec) => (isFilm(spec) && spec.narration.kind === "voice" ? filmTiming(spec.scenes, spec.narration.voiceId) : null);
/** The AI voice is recorded for the video's current words and voice (no new recording is paid). */
export function narrationCurrent(spec: StorySpec) {
  return spec.narration.kind === "voice" && !!spec.generated?.voiceAssetId && spec.generated.key === narrationKey(narrationVoice(spec.narration.voiceId, spec.scenes), voicedScript(spec.scenes));
}

/** What a presenter video is made from: the avatar, its quality and the AI voice's words (a change needs a new one). */
export const presenterKey = (spec: StorySpec) =>
  spec.presenter && spec.narration.kind === "voice"
    ? `${spec.presenter.avatarId}:${spec.presenter.quality}:${narrationKey(narrationVoice(spec.narration.voiceId, spec.scenes), voicedScript(spec.scenes))}` : "";
/**
 * The presenter's video is made for the video's current avatar, quality and words, from the recording it keeps (no
 * new one is paid). A new recording always needs a new presenter video: the lips follow the recording.
 */
export const presenterCurrent = (spec: StorySpec) =>
  !!spec.presenter && narrationCurrent(spec) && !!spec.presented && spec.presented.key === presenterKey(spec) && spec.presented.voiceAssetId === spec.generated?.voiceAssetId;
/** Whether scene `index` of a story shows its presenter instead of a picture. */
export const showsPresenter = (spec: StorySpec, index: number) =>
  !!spec.presenter && !spec.backdrop && presenterScene(spec.presenter.layout, spec.scenes[index], index);
/** Whether the video shows its presenter at all (in "Presenter + pictures", scenes with chosen media keep them). */
export const presenterShown = (spec: StorySpec) => spec.scenes.some((_, i) => showsPresenter(spec, i));
/** Whether the video needs a new presenter video (paid): it shows a presenter that has none for its avatar, quality and words. */
export const presenterNeeded = (spec: StorySpec) => presenterShown(spec) && !presenterCurrent(spec);

/**
 * An AI picture or clip to make: its asset goes to `key` of the scene at `path`. A clip `from` a picture is made from
 * the asset in that field of the same scene (made earlier in the same run); `seconds`: its length.
 */
export type PendingMedia = {
  kind: "image" | "clip"; prompt: string; path: (string | number)[]; key: string; from?: string; seconds?: 5 | 10; quality?: ClipQuality;
  /** The clip model an administrator chose for the scene. */
  clipModel?: ClipModel;
  /** A reference sheet (pictureSheets) instead of a scene's picture: its key, kept with the picture. */
  sheet?: string;
  /** A cinematic video's clip: made with its own ambient sound where the model can (shared/film.ts). */
  audio?: boolean;
  /** A talking scene's clip: the picture lip-synced to the scene's stretch of the voice, so made after it (shared/drama.ts). */
  lipSync?: boolean;
  /** A film's shot: an acted clip that says its line in a voice like `voiceId`'s, asked for `seconds` long (shared/drama.ts). */
  acted?: { voiceId: string; seconds: number };
  /** A film's cutaway: a clip without speech from the picture, made after the voice, as long as its scene (shared/drama.ts). */
  cutaway?: boolean;
  /** An ad's picture or shot: drawn, or filmed from its picture, with the product's photos (shared/ad.ts). */
  product?: true;
  /** A picture drawn with the photos of the people the video is for (shared/people.ts). */
  people?: true;
  /**
   * An ad filmed in one shot (shared/ad.ts): one clip for the whole video, made after the voice and as long as it
   * (asked for about this many seconds until then); it becomes the video's background clip.
   */
  oneShot?: number;
  /**
   * A demo's recording (shared/demo.ts): the app recorded while the voice's words are said, made after the voice and
   * as long as it, by the recorder; it becomes the video's background clip. `demo` is the key it is made for.
   */
  demo?: string;
  /** What it costs, when not a clip's usual price by its length and quality. */
  credits?: number;
  /** The model the clip is made with whoever owns it: an ad's shots are its model's (shared/ad.ts). */
  fixedModel?: ClipModel;
};
/** The credits of a picture or clip still to make that is priced as a clip. */
export const pendingClipCredits = (m: PendingMedia) => m.credits ?? clipCredits([{ seconds: m.seconds ?? 5, quality: m.quality }]);
/**
 * A reference sheet a story's pictures are drawn from (shared/story.ts); `key` names what it is drawn from. A film
 * (shared/drama.ts) also has a master shot of each place ("scene"): the place with the people of its scenes in it,
 * drawn from the place's and the characters' sheets, from which every shot set there is drawn.
 */
export type PictureSheet = { kind: "character" | "place" | "scene"; prompt: string; key: string; place?: string };
/**
 * The reference sheets of a story: its recurring characters (when it has a subject) and each place (by placeKey) at
 * least two of its AI pictures are set in; none with fewer than two AI pictures or a background clip.
 */
export function pictureSheets(spec: StorySpec): PictureSheet[] {
  // An ad's pictures are drawn from the photos of its product, never from a drawn sheet; so are those of a video with
  // photos of its people.
  if (spec.product || spec.people || spec.demo) return [];
  const drawn = spec.backdrop ? [] : spec.scenes.filter((s, i) => (s.source === "image" || s.source === "clip") && !showsPresenter(spec, i));
  if (drawn.length < 2) return [];
  const sheet = (kind: PictureSheet["kind"], prompt: string, place?: string): PictureSheet => ({ kind, prompt, key: `sheet:${fingerprint(prompt)}`, ...(place && { place }) });
  const out = spec.subject?.trim() ? [sheet("character", characterSheetPrompt(spec.subject, spec.style))] : [];
  // A film's cast: everyone who says a line in it. The people of a place are those who speak or are named in its shots.
  const film = isShotFilm(spec);
  const cast = film ? [...new Set(spec.scenes.flatMap((s) => (s.speaker?.trim() ? [s.speaker.trim()] : [])))] : [];
  for (const p of spec.places ?? []) {
    const here = drawn.filter((s) => placeOf([p], s.place));
    if (here.length < 2) continue;
    out.push(sheet("place", placeSheetPrompt(p, spec.style, spec.look), placeKey(p.label)));
    if (!film) continue;
    const people = cast.filter((name) => here.some((s) => s.speaker?.trim() === name || s.description.toLowerCase().includes(name.toLowerCase())));
    out.push(sheet("scene", masterShotPrompt(p, people, spec.style, spec.look), placeKey(p.label)));
  }
  return out;
}
/** Every AI picture or clip the video still asks for, pictures first and then the clips made from them. */
export function pendingMedia(spec: Spec): PendingMedia[] {
  const out: PendingMedia[] = [];
  // A clip of a long video asks for no AI media.
  if (isHighlight(spec)) return out;
  // An ad in one shot (shared/ad.ts): no pictures, one clip for the whole video, which becomes its background clip.
  if (spec.product && oneShotOf(spec.product.model)) {
    const seconds = oneShotSeconds(speechSeconds(storyScript(spec.scenes)), spec.product.model);
    if (!spec.backdrop)
      out.push({
        kind: "clip", prompt: oneShotPrompt(spec.scenes.map((s) => s.description), spec.product.assets.length, spec.product.name), path: [], key: "backdrop",
        quality: AD_CLIP_QUALITY, product: true, audio: true, oneShot: seconds, credits: oneShotCredits(seconds, spec.product.model),
      });
    return out;
  }
  // A demo (shared/demo.ts): no pictures, one recording of the app for the whole video, free, made again whenever
  // its words or steps change.
  if (spec.demo) {
    if (!demoRecorded(spec)) out.push({ kind: "clip", prompt: `Recording of ${spec.demo.url}`, path: [], key: "backdrop", demo: demoKey(spec), credits: 0 });
    return out;
  }
  // A background clip replaces the pictures of every scene.
  if (spec.backdrop) return out;
  // A scene the presenter speaks on shows no picture.
  spec.scenes.forEach((s, i) => {
    if ((s.source === "image" || s.source === "clip") && !s.imageId && !showsPresenter(spec, i))
      out.push({
        kind: "image", path: ["scenes", i], key: "imageId",
        prompt: scenePrompt(s.description, spec.subject, spec.style, spec.look, placeOf(spec.places, s.place))
          + (spec.people ? PEOPLE_STILL : "")
          + (spec.product ? adStill(i, spec.product.name) : s.acted || s.cutaway || (spec.film && s.lipSync) ? shotStill(s) : spec.film ? filmStill(i) : ""),
        ...(spec.product && { product: true as const }),
        ...(spec.people && { people: true as const }),
      });
  });
  // A lip-synced clip follows the voice it was made to: a voice still to be recorded (new words, another voice) needs it again.
  const voiceChanges = spec.narration.kind === "voice" && !narrationCurrent(spec);
  // A film's shot is made for its line: other words, another voice or tone need a new take.
  const narrator = spec.narration.kind === "voice" ? spec.narration.voiceId : "";
  spec.scenes.forEach((s, i) => {
    if (s.source === "clip" && s.acted) {
      if (!s.clipId || s.take?.key !== takeKey(s, narrator))
        out.push({
          kind: "clip", prompt: shotPrompt(s, i, languageName(spec.language)), path: ["scenes", i], key: "clipId", from: "imageId",
          seconds: clipFor(shotSeconds(s.text)), quality: "high", acted: { voiceId: s.voiceId || narrator, seconds: shotSeconds(s.text) },
        });
    } else if (s.source === "clip" && s.lipSync && (!s.clipId || voiceChanges) && !showsPresenter(spec, i))
      out.push({ kind: "clip", prompt: lipSyncPrompt(s.speaker, s.text), path: ["scenes", i], key: "clipId", from: "imageId", seconds: s.clipSeconds, quality: s.clipQuality, lipSync: true });
    else if (s.source === "clip" && s.cutaway && !s.clipId && !showsPresenter(spec, i))
      out.push({ kind: "clip", prompt: cutawayPrompt(s, i), path: ["scenes", i], key: "clipId", from: "imageId", seconds: s.clipSeconds, quality: s.clipQuality, cutaway: true });
    else if (s.source === "clip" && spec.product && !s.clipId)
      // An ad's shot: filmed from its picture with the product's photos, with its own sound; by HeyGen Video 1, from the picture alone.
      out.push({
        kind: "clip", prompt: adClipPrompt(s.description, i), path: ["scenes", i], key: "clipId", from: "imageId", seconds: s.clipSeconds, quality: s.clipQuality, product: true, audio: true,
        ...(spec.product.model === "heygen" && { fixedModel: "heygen-video-1" as const }),
      });
    else if (s.source === "clip" && !s.cutaway && !s.clipId && !showsPresenter(spec, i))
      out.push({
        kind: "clip", prompt: spec.film ? filmClipPrompt(s.description, i) : clipPrompt(s.description), path: ["scenes", i], key: "clipId", from: "imageId",
        seconds: s.clipSeconds, quality: s.clipQuality, clipModel: s.clipModel, ...(spec.film && { audio: true }),
      });
  });
  return out;
}
/** How many scenes of one video are made again for free (each once). */
export const FREE_REDO_SCENES = 3;
/** A scene's key for its free redo: its description's (another description is another picture, not a redo). */
export const redoKey = (description: string) => fingerprint(description.trim());
/**
 * The free redo. The AI can get a picture or a clip wrong (a hand with six fingers, a face that changed): making one
 * scene's picture or clip again, as it was asked for, costs nothing the first time. Free are, of an edit's pending
 * pictures and clips, those of a scene that
 *  - is where it was, with the same description, in the same art style (and a clip of the same length and quality),
 *  - had the picture or clip in `before` (the video as it is stored) and now asks for it again, and
 *  - has not had its free redo: one per scene, covering its picture and its clip when both are redone together,
 * for up to FREE_REDO_SCENES scenes of a video (the site pays the provider for each).
 * A redo that was given and never arrived (its run failed) stays free. Not a product ad's pictures and shots (they
 * are priced by the ad's film model, many credits a shot). Returns them, and `keys`: what to record as given
 * (`redone` of the spec).
 */
export function freeRedos(spec: Spec, before?: Spec): { media: Set<PendingMedia>; keys: Record<string, ("image" | "clip")[]> } {
  const media = new Set<PendingMedia>(), keys: Record<string, ("image" | "clip")[]> = {};
  if (!before || isHighlight(spec) || isHighlight(before) || spec.style !== before.style) return { media, keys };
  const given = before.redone ?? {};
  let left = FREE_REDO_SCENES - Object.keys(given).length;
  for (const m of pendingMedia(spec)) {
    if (m.path[0] !== "scenes" || m.oneShot || m.demo || m.sheet || m.product) continue;
    const i = m.path[1] as number, now = spec.scenes[i], was = before.scenes[i];
    if (!now || !was || was.description !== now.description || was.source !== now.source) continue;
    if (m.kind === "clip" && (was.clipSeconds !== now.clipSeconds || was.clipQuality !== now.clipQuality || was.clipModel !== now.clipModel)) continue;
    const key = redoKey(now.description);
    const had = m.kind === "image" ? !!was.imageId && !now.imageId : !!was.clipId && !now.clipId;
    const asked = m.kind === "image" ? !was.imageId : !was.clipId;
    // The first redo of the scene; or one given before that never arrived.
    if (had ? !given[key] && (!!keys[key] || left > 0) : asked && given[key]?.includes(m.kind)) {
      if (!keys[key] && !given[key]) left--;
      media.add(m);
      keys[key] = [...new Set([...(keys[key] ?? given[key] ?? []), m.kind])];
    }
  }
  return { media, keys };
}
/**
 * Credits to make a video ready. A new video costs its length (narration and every picture included, `seconds`: the
 * owner's recording when it narrates); a made one only what an edit asks for again: new narration for changed words,
 * new pictures. AI clips are paid by their length either way, and a presenter by the voice's length whenever it has no
 * video for the current avatar, quality and words. A scene's first redo is free (freeRedos, against `before`, the
 * stored spec). A clip of a long video costs its moment's length, and again only when an edit (from `before`) moves
 * it mostly off the footage it was last paid for (paidMoment).
 */
export function specCredits(spec: Spec, initial: boolean, seconds?: number, before?: Spec) {
  // A clip: its moment's length when it is new, or moved mostly onto footage that wasn't paid for; other edits are
  // free. Measured against what was paid, never the edit before: a chain of edits that each keep half of the one
  // before would otherwise stretch or move a clip anywhere for free.
  if (isHighlight(spec)) {
    const length = spec.source.end - spec.source.start;
    if (initial) return highlightCredits(length);
    if (!before) return 0;
    const paid = isHighlight(before) ? paidMoment(before) : null;
    const kept = !!paid && paid.assetId === spec.source.assetId && momentOverlap(paid, spec.source) >= 0.5;
    return kept ? 0 : highlightCredits(length);
  }
  const all = pendingMedia(spec);
  const presenter = spec.presenter && presenterNeeded(spec) ? presenterCredits(spokenSeconds(spec), spec.presenter.quality) : 0;
  // A translation has its pictures from the video it translates: it pays for what it makes, the new voice.
  if (spec.translationOf) initial = false;
  if (initial) return videoCredits(seconds ?? spokenSeconds(spec)) + all.filter((m) => m.kind === "clip").reduce((n, m) => n + pendingClipCredits(m), 0) + presenter;
  // An edit of a made video: what it makes again, less each scene's free redo. (pendingMedia makes its list anew each
  // time, so the free ones are told by where they are.)
  const free = new Set([...freeRedos(spec, before).media].map((m) => `${m.kind}:${m.path.join(".")}`));
  const pending = all.filter((m) => !free.has(`${m.kind}:${m.path.join(".")}`));
  const clips = pending.filter((m) => m.kind === "clip").reduce((n, m) => n + pendingClipCredits(m), 0);
  // A film records no narration: its lines are said in its clips.
  const voice = spec.narration.kind === "voice" && !narrationCurrent(spec) && !isFilm(spec) ? voiceCredits(storyScript(spec.scenes)) : 0;
  return voice + pictureCredits(pending.filter((m) => m.kind === "image").length) + clips + presenter;
}
export { voiceCredits, speechSeconds };

/** How long the narration speaks, which a new video is charged by: its recorded words, else the script's estimate. */
export function spokenSeconds(spec: Spec) {
  if (isHighlight(spec)) return spec.source.end - spec.source.start;
  const film = filmClock(spec);
  if (film) return film.duration;
  return narrationCurrent(spec) && spec.generated?.words.length ? spec.generated.words.at(-1)!.end : speechSeconds(storyScript(spec.scenes));
}
/** Rough length of the finished video in seconds (the real one is known after rendering). */
export function estimatedSeconds(spec: Spec) {
  if (isHighlight(spec)) return spokenSeconds(spec);
  if (filmClock(spec)) return spokenSeconds(spec);
  return spokenSeconds(spec) + (narrationCurrent(spec) && spec.generated?.words.length ? 0.3 : 0.5);
}
/**
 * The video with its drawn pictures brought to life: every scene that shows an AI picture (or, of those, the scenes
 * of `only`, by index) becomes an AI clip made from its picture, as long as the scene needs (5 or 10 seconds, by the
 * recorded voice or the script's estimate). As the editor's "AI clips for all picture scenes" does it. A video over
 * a background clip shows no pictures, a presenter that fills the frame hides them, an ad's shots are filmed
 * already: none of those change. `count`: how many scenes changed.
 */
export function animatedSpec(spec: StorySpec, quality: ClipQuality = "regular", only?: number[]): { spec: StorySpec; count: number } {
  if (spec.backdrop || spec.product || spec.demo) return { spec, count: 0 };
  const recorded = narrationCurrent(spec) && spec.generated?.words.length ? spec.generated.words : null;
  const said = recorded ?? estimatedTimings(textWords(storyScript(spec.scenes)));
  const timed = storyTiming(spec.scenes, said, Math.max(1, (said.at(-1)?.end ?? 1) + (recorded ? 0.3 : 0.5))).scenes;
  let count = 0;
  const scenes = spec.scenes.map((s, i) => {
    if (s.source !== "image" || (only && !only.includes(i)) || (showsPresenter(spec, i) && spec.presenter!.layout === "full")) return s;
    count++;
    return { ...s, source: "clip" as const, clipId: undefined, clipSeconds: clipFor(timed[i] ? timed[i].end - timed[i].start : 5), clipQuality: quality };
  });
  return { spec: { ...spec, scenes }, count };
}
/**
 * Why a video can't be translated into another language, or null when it can: its pictures and clips are kept and
 * only the words are said again, so the words must be the AI voice's and nothing on screen may say them.
 */
export function translatable(spec: Spec): string | null {
  if (isHighlight(spec)) return "A clip of a long video can't be translated: the people in it speak.";
  if (spec.narration.kind !== "voice") return "This video is narrated by your own recording, which can't be translated.";
  if (spec.scenes.some((s) => s.acted || s.lipSync || s.cutaway)) return "A film's lines are said in its shots, so it can't be translated.";
  if (spec.presenter) return "A video with a presenter can't be translated yet.";
  if (spec.product && oneShotOf(spec.product.model)) return "An ad filmed in one shot can't be translated yet.";
  if (spec.demo) return "A product demo can't be translated yet: its recording follows its own words.";
  if (pendingMedia(spec).length) return "Make the video first: a translation uses its pictures.";
  return null;
}
/** All of the owner's media asset IDs a spec references, for ownership checks. */
export function referencedAssets(spec: Spec): string[] {
  const ids: (string | undefined)[] = [];
  if (isHighlight(spec)) {
    ids.push(spec.source.assetId, spec.music?.assetId);
    return [...new Set(ids.filter((x): x is string => !!x))];
  }
  if (spec.narration.kind === "upload") ids.push(spec.narration.assetId);
  ids.push(spec.presented?.assetId);
  for (const s of spec.scenes) ids.push(s.imageId, s.clipId, s.assetId);
  if (spec.product) ids.push(...spec.product.assets);
  if (spec.people) ids.push(...spec.people.assets);
  ids.push(spec.demo?.cards?.logo);
  if (spec.music?.assetId) ids.push(spec.music.assetId);
  if (spec.backdrop?.assetId) ids.push(spec.backdrop.assetId);
  return [...new Set(ids.filter((x): x is string => !!x))];
}
/** Library items a spec references (sound effects while they are on). */
export function referencedLibrary(spec: Spec): string[] {
  if (isHighlight(spec)) return spec.music?.trackId ? [spec.music.trackId] : [];
  const sounds = playedSounds(spec);
  const ids: (string | undefined)[] = [spec.music?.trackId, spec.backdrop?.libraryId, ...spec.scenes.map((s) => s.libraryId), sounds.transitionId, ...sounds.scenes];
  return [...new Set(ids.filter((x): x is string => !!x))];
}
/** The hook shown in lists: the first sentence. */
export function specHook(spec: Spec) {
  if (isHighlight(spec)) return spec.headline?.text || spec.title || spec.topic || "Clip";
  return storyScript(spec.scenes).split(/(?<=[.!?…])\s/)[0] || spec.topic || "";
}
/** A value with every object's keys in order: two specs that say the same compare equal however they were put together. */
const ordered = (v: unknown): unknown => Array.isArray(v) ? v.map(ordered)
  : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, ordered((v as Record<string, unknown>)[k])])) : v;
/**
 * The parts of a spec that change the picture or sound; edits elsewhere (caption, hashtags, title, a clip's moment
 * note, the moment it was last paid for) need no new render. Compared as text, with the keys in order: a run writes
 * a scene's new picture at the end of the scene, the editor sends it where the schema has it.
 */
export function visualPart(spec: Spec) {
  const { caption: _c, hashtags: _h, title: _t, topic: _o, ...rest } = spec;
  // Which scenes had their free redo is the server's bookkeeping, not something the video shows.
  if ("redone" in rest) delete (rest as Partial<StorySpec>).redone;
  if ("moment" in rest) delete (rest as Partial<HighlightSpec>).moment;
  if ("paid" in rest) delete (rest as Partial<HighlightSpec>).paid;
  return JSON.stringify(ordered(rest));
}
