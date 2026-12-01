import { SITE } from "./site";
// What videos cost in credits. The server charges by these rules and the pricing page shows them, so the two cannot
// drift. Rendering (subtitles, music, sound effects, transitions, timing) never costs credits.

/**
 * A new video: one credit per started 20 seconds, its narration and every AI picture included (a 30-second video is
 * 2 credits). Its 7 pictures, 2–4 reference sheets, the voice and the script cost about $0.52 for 30 seconds.
 */
export const SECONDS_PER_CREDIT = 20;
/** New narration for a made video's changed words: one credit per started 30 seconds (the voice alone costs little). */
export const NARRATION_SECONDS_PER_CREDIT = 30;
/** Redoing pictures of a made video: one credit per started 5 new pictures. */
export const PICTURES_PER_CREDIT = 5;
/**
 * Bringing a scene to life: an AI clip made from its picture, per 5 seconds 1 credit at regular quality (720p) and 2
 * at high quality (1080p, a finer model that costs more to run).
 */
export const clipQualities = ["regular", "high"] as const;
export type ClipQuality = (typeof clipQualities)[number];
export const CLIP_CREDITS: Record<ClipQuality, number> = { regular: 1, high: 2 };
/**
 * The models a scene's picture can be brought to life with: on fal (server/providers/fal.ts), and HeyGen Video 1 with
 * the HeyGen key (server/providers/heygen.ts). Everyone gets the operator's choice (FAL_CLIP_MODEL, Kling unless set);
 * administrators can pick one per scene from FAL_CLIP_MODEL_ADMIN's list to compare them. A clip costs the same
 * credits whatever its model.
 */
export const clipModels = ["kling", "minimax-h3", "flux-3-max", "heygen-video-1"] as const;
export type ClipModel = (typeof clipModels)[number];
export const isClipModel = (m: unknown): m is ClipModel => typeof m === "string" && (clipModels as readonly string[]).includes(m);
export const clipModelNames: Record<ClipModel, string> = { kling: "Kling 2.5 Turbo", "minimax-h3": "MiniMax H3", "flux-3-max": "FLUX 3 Max", "heygen-video-1": "HeyGen Video 1" };
export const CLIP_SECONDS = 5;
/**
 * An on-screen presenter (shared/presenter.ts): an avatar who speaks the whole AI voice, lip-synced, per started 5
 * seconds of the voice 1 credit at regular quality and 3 at high quality — in step with what the avatar service
 * charges for them (about $0.04 and $0.12 a second).
 */
export const presenterQualities = ["regular", "high"] as const;
export type PresenterQuality = (typeof presenterQualities)[number];
export const PRESENTER_CREDITS: Record<PresenterQuality, number> = { regular: 1, high: 3 };
export const PRESENTER_SECONDS = 5;
/**
 * A clip of a long video (shared/highlights.ts): one credit per started minute of its moment. Edits are free while
 * at least half of the clip lies in the moment it was last paid for; moved mostly onto other footage, it costs a new clip.
 */
export const HIGHLIGHT_SECONDS_PER_CREDIT = 60;
/** Transcribing a long video (over 10 minutes, for clips): one credit per started 30 minutes of it. */
export const SPEECH_CREDIT_SECONDS = 1800;
/** English speech runs at about 15 characters a second; lengths are estimated from the script before it is spoken. */
export const SPEECH_CHARS_PER_SECOND = 15;

export const speechSeconds = (text: string) => Math.max(2, Math.ceil(text.trim().length / SPEECH_CHARS_PER_SECOND));
/** A new video of `seconds` (narration included). */
export const videoCredits = (seconds: number) => Math.max(1, Math.ceil(seconds / SECONDS_PER_CREDIT - 1e-9));
/** New narration for a made video's changed words. */
export const voiceCredits = (text: string) => Math.max(1, Math.ceil(speechSeconds(text) / NARRATION_SECONDS_PER_CREDIT - 1e-9));
/** New pictures for a made video. */
export const pictureCredits = (count: number) => (count > 0 ? Math.ceil(count / PICTURES_PER_CREDIT) : 0);
/** AI clips of these lengths and qualities (regular unless said). */
export const clipCredits = (clips: { seconds: number; quality?: ClipQuality }[]) =>
  clips.reduce((n, c) => n + CLIP_CREDITS[c.quality ?? "regular"] * Math.ceil(c.seconds / CLIP_SECONDS), 0);

/** A presenter speaking a voice of `seconds`. */
export const presenterCredits = (seconds: number, quality: PresenterQuality) =>
  PRESENTER_CREDITS[quality] * Math.max(1, Math.ceil(seconds / PRESENTER_SECONDS - 1e-9));
/** A clip of a moment `seconds` long. */
export const highlightCredits = (seconds: number) => Math.max(1, Math.ceil(seconds / HIGHLIGHT_SECONDS_PER_CREDIT - 1e-9));
/** Transcribing a video of `seconds` (shown before it is charged). */
export const speechCredits = (seconds: number) => Math.max(1, Math.ceil(seconds / SPEECH_CREDIT_SECONDS - 1e-9));

/** "1 credit", "12 credits" */
export const creditsLabel = (n: number) => `${n.toLocaleString(SITE.locale)} credit${n === 1 ? "" : "s"}`;

/**
 * One line of the credit history (Billing): something that spent credits (a negative number), added them (positive)
 * or cost nothing (0: a free edit, a free redo).
 */
export type CreditEntry = {
  id: string;
  /** When, in seconds. */
  at: number;
  /**
   * `video`: a new video or clip; `edit`: a made video made again after a change; `transcription`: a long video
   * listened to; `pack`: a credit pack bought; `month`: a month's credits of the plan (`plan`); `trial`: the free
   * credits; `rollover`: credits brought over from the month before; `call`: credits given for a call with us.
   */
  kind: "video" | "edit" | "transcription" | "pack" | "month" | "trial" | "rollover" | "call";
  credits: number;
  /** `refunded`: the credits came back (a failed video) or were taken back (a refunded pack); `working`: still being made. */
  state?: "refunded" | "working";
  /** The video's or file's name, and the video while it exists. */
  title?: string;
  videoId?: string;
  /** A clip cut from a long video. */
  clip?: boolean;
  /** How many scenes were made again for free in this edit. */
  redos?: number;
  /** A month's plan, and whether it was given by us. */
  plan?: string;
  granted?: boolean;
};
export type CreditHistory = {
  entries: CreditEntry[];
  /** Ask for the entries before this time to read on; null at the end. */
  next: number | null;
  /** Credits of this month spent on videos that were deleted since (their lines went with them). */
  unlisted: number;
};
