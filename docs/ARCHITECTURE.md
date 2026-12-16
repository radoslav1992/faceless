# Architecture

## Stack

React 19 + React Router + Vite (client, `src/`), a Hono Worker (`server/`), Cloudflare D1 (schema in
`migrations/0001_initial.sql`), a private R2 bucket (`MEDIA`), two Workflows (`ContentGeneration`, `Publication`), a
Containers pool of three FFmpeg renderers (`renderer/server.py`, reached through the `MediaRenderer` Durable Object),
two browser recorders for product demos (`recorder/`, `DemoRecorder`),
Workers AI for text, and a cron every minute. Contracts shared by the client and the Worker live in `shared/`: plans
and credits, series settings and schedules, templates and video types, the video spec and its timing, captions and
on-screen text, renderer payloads and the networks' limits.

## Request flow

Everything is one Worker (`server/index.ts`); static assets are served by the `ASSETS` binding with the Worker first.
Each request passes, in order:

1. **Headers** on every answer: `nosniff`, `Referrer-Policy`, `X-Frame-Options: DENY`, a `Permissions-Policy`, HSTS on
   https and a Content-Security-Policy (`default-src 'self'` plus Turnstile for pages; `default-src 'none'` for
   `/api/v1/*` and `/mcp`). API answers without their own caching get `Cache-Control: no-store`.
2. **One public address**: a request on another host is redirected (308, method and body kept) to the same path on
   `SITE_URL`; `*.workers.dev` and localhost are left alone (`canonicalUrl` in `server/config.ts`).
3. **Body limits**: 8 MiB + 1 KiB for an upload part, 60 MB for an administrator's library upload, 30 MB for the
   samples AI describes a library file from (`/api/admin/library/describe`), 1 MiB otherwise.
4. **API key routes**, mounted before the Origin check (they use no cookies, so no CSRF risk): the REST API at
   `/api/v1` and the MCP server at `/mcp` (`server/api.ts`).
5. **Origin check**: every non-GET/HEAD request to `/api/*` must carry `Origin` equal to `SITE_URL`'s origin, except
   the signed Stripe webhook.
6. `POST /api/billing/webhook`, `GET /api/health` (D1 reachable: 200, else 503), then the public routes
   (`/api/public/config`, `/api/contact`).
7. **Capability links** (a token in the URL, no session): `/api/render-inputs` (the renderer and fal read a run's
   inputs), `/api/upload-inputs` (the renderer reads an upload it checks), `/api/publish-media` (Instagram fetches a
   video).
8. **Session**: the HttpOnly cookie's token is looked up by its SHA-256 in `sessions` (30 days). `/api/auth` follows.
9. **Sign-in required** for the rest (a social network's callback without a session goes to `/login`):
   `/api/billing`, `/api/series`, `/api/videos`, `/api/story`, `/api/media`, `/api/library`, `/api/accounts`,
   publishing under `/api` (`/videos/:id/publish`, `/publications…`), `/api/settings`, `/api/keys` and `/api/admin`
   (administrators only; others get 404).
10. Unknown `/api/*` paths answer 404 JSON. Other paths go to `server/pages.ts`: `robots.txt`, `sitemap.xml`, the
    installable app's files (`/sw.js` with `Cache-Control: no-cache`, `/manifest.webmanifest` with its own type,
    `/offline.html` with a 200) and the single-page app document with each public page's title, description,
    canonical/Open Graph tags and share image (`shared/seo.ts`, `public/og-image.png`) and its schema.org JSON-LD
    (`shared/structured-data.ts`: the product and its plans on the home and pricing pages, FAQs, breadcrumbs); unknown
    paths get the app's not-found page with a real 404. A public page's document is its own HTML, rendered at build
    (`npm run build` builds `src/prerender.tsx` for the server and `scripts/prerender.mjs` writes every public page into
    `dist/_pages/<route>/index.html`, which `documentPath` serves), so crawlers that run no JavaScript read its words;
    the browser then takes over that markup (`hydrateRoot` in `src/main.tsx`). Signed-in pages get the empty app shell,
    and so does a public page without a prerendered file (local development).

**Installable app (PWA).** `index.html` links the manifest (`public/manifest.webmanifest`: name, icons, `start_url`
`/app`, standalone display, shortcuts) and the Apple touch icon. `src/install.ts` registers `public/sw.js` in
production builds and shows "Install app" in the sidebar: the browser's own dialog (`beforeinstallprompt`), or the
Share → Add to Home Screen steps on iPhone and iPad. The service worker caches only the site's own static files:
hashed build files (`/assets/…`) once fetched (the newest 150 kept), icons, fonts and the manifest (served from the
cache, refreshed in the background), and the offline page. Pages always come from the network first, so a deploy shows
at once; without a connection a page shows `public/offline.html`. It never answers `/api/…` (data, media files,
capability links, OAuth callbacks), `/mcp`, crawler files, requests other than GET, or video range requests.
Changing what it caches means bumping `VERSION` in `sw.js` (old caches are deleted when the new worker activates).

Errors: an `HTTPException` becomes `{error}` with its status; a zod error 400 with the fields; anything unexpected 503
with a reference that is logged as `Request failed` (billing routes answer their own plain message). The `scheduled`
handler runs `maintenance()` every minute.

## Data model

`migrations/0001_initial.sql`, `0002_clips.sql` (runs of kind `speech`), `0003_voices.sql` (narration voices) and
`0004_library.sql` (library pictures, descriptions and the AI mark), `0005_style_examples.sql` (each style's example
video), `0006_example_previews.sql` (the examples' short previews), `0007_library_categories.sql` (library items'
genre or category), `0008_avatars.sql` (the presenters' avatars), `0009_growth.sql` (affiliates, commissions,
payouts and calls for credits), `0010_tiktok_drafts.sql`, `0011_youtube_data.sql` (YouTube channel details' age, the
"made for kids" answer), `0012_sound_effects.sql` (library sound effects), `0015_series_character.sql` (a series'
main character as drawn), `0016_voice_clones.sql` (customers' cloned voices), `0017_agent.sql` (the assistant's
chats, drafts and skills) and `0018_graphic_icons.sql` (the site's own icons for the explainer graphics); D1 always
enforces foreign keys.

| Area | Tables |
| --- | --- |
| Accounts | `users`, `sessions`, `auth_tokens` (verify/reset), `rate_limits`, `terms_acceptances`, `contact_messages`, `cleanup_tasks` |
| Billing | `subscriptions` (Stripe subscriptions and `grant_` rows), `stripe_status`, `stripe_reconciled`, `billing_events` (webhook de-duplication), `checkout_intents`, `usage_windows`, `trial_history`, `credit_topups`, `media_limits`, `checkout_consents`, `withdrawals` |
| Social | `social_accounts` (sealed credentials), `oauth_states` |
| Making videos | `series`, `videos`, `runs`, `media_assets`, `media_parts`, `library_items`, `voices`, `style_examples` |
| Publishing | `publications` (status, attempts, media-link token, provider ticket, URL, stats) |
| API | `api_keys` (SHA-256 of the key and a short prefix only) |
| Operations | `operations_state`, `manual_reviews` |

Triggers keep the rules in the database, so no code path can skip them:

- **Credits**: `run_credit_reserve` refuses a run (a video's, or a long video's paid transcription) whose credits do
  not fit its usage window (`QUOTA_EXCEEDED`),
  `run_credit_charge` adds them to `used` in the same transaction, and `run_refund` gives them back exactly once when
  a queued or running run becomes `failed`. `run_active_limit` allows 20 active runs per person (`RUNS_BUSY`).
- **Storage**: `media_storage_limit` (the plan's bytes in `media_limits`) and `media_file_limit` (5,000 files) answer
  `STORAGE_FULL`. A run records its files after storing them in R2, so no run starts without room for its render and
  cover (`storageFull`: less than 1 MB or 2 files left refuses a new video, an edit that makes one again, a retry and a
  series episode, before anything is paid); a file a run then can't record is deleted at once and the run fails with
  `STORAGE_FULL` (refunded, the owner told to make room).
- **Work in progress**: `video_busy`, `account_busy` and `user_busy` refuse deletes while a run or a publication is
  under way.
- **Cleanup**: `media_cleanup`, `library_cleanup`, `style_example_cleanup` and `user_cleanup` queue R2 keys or prefixes
  in `cleanup_tasks`;
  `evidence_account_deleted` marks terms acceptances and checkout consents of a deleted account.

Unique indexes that carry rules: `videos_series_slot` (one video per series slot), `one_active_run_per_video`,
`runs(user_id, idempotency_key)` (a retried request or step finds its earlier run), `one_active_speech_per_asset` (one
paid transcription of a video at a time), `publication_once` (a video is
scheduled, publishing or published at most once per account) and `social_accounts(user_id, platform, external_id)`.

## A video

A video's editable description is its **spec** (`shared/formats.ts`, validated with zod on every write), of one of two
formats: `story` (below) or `highlight`, a clip of one of the owner's long videos (see [Clips](#clips-from-long-videos)).
A story's spec holds the video type (`kind`: `story`, `pov`, `mashup`, `script`, `backdrop`), the narration (an AI voice by ID, or one of the owner's
audio/video uploads with an optional exact script), the language, 1–40 scenes (their words, a picture description, key
words, the picture's source, the transition in and the AI voice's tone), one art style (`shared/story.ts`, 15 prompt suffixes), one
recurring subject, one look (the video's world: place and era, time of day, light, colours), captions (on/off, one
of 21 styles), an optional on-screen headline (`shared/headline.ts`), an
optional background clip that replaces the pictures (storytime), music (a library track or an upload, with a volume),
sound effects (`sounds`: on or off, a volume and the whoosh of scene changes; a scene's own sound is its `soundId`;
a video without `sounds` has none), and the post text (caption, hashtags, title, topic). `generated` (the recorded AI voice and its word timings) is owned
by the server: the browser never sets it. Its words count as written (one per run of non-space characters), each cut
to 80 characters (`MAX_WORD_CHARS`: a link in a scene is one long word), also when an older spec is read.

A scene's picture is an **AI image** (made once, then shown with a slow zoom or pan), an **AI clip** made from that
image (5 or 10 s), the owner's **image or video**, or a **library clip or picture**, chosen scene by scene in the
editor; one button there turns every AI-picture scene into an AI clip as long as its scene (5 or 10 s), at the selected
scene's clip quality, with its price,
and a scene still to make is labelled with what it will be. Scenes hold words, never times:
times come from the voice's word timings, so an edit only moves words between scenes and keeps the paid recording
(`narrationKey`: voice, length and a fingerprint of the script).

**Credits** (`specCredits`, `shared/credits.ts`): a new video costs 1 credit per started 20 seconds of its estimated
length (the owner's recording by its own length), everything included: a 30-second video is 2 credits and costs about
$0.52 to make (7 pictures and 2–4 reference sheets with Nano Banana 2.1 at ~$0.04 each, the voice, the script), which
leaves a margin of about 27–59% on every plan, as yearly billing is ten months' price for twelve
(`PAID_MONTHS_A_YEAR`). Plus per 5 seconds of AI clip 1 credit at
regular quality (Kling 2.5 Turbo Standard, 720p, ~$0.21 per 5 s on fal) or 2 at high quality (Pro, 1080p, ~$0.35), so
a clip credit costs at most ~$0.21 to make, below a credit's value on every plan. The quality is the scene's
`clipQuality` (regular unless chosen), which picks the fal model (`IMAGE_CLIP_MODELS`). An
edit of a made video costs only what it asks for again: new narration when the words or voice changed (1 credit per
started 30 seconds), 1 credit per 5 new pictures, and new clips. A video never made (its first run failed and was
refunded) costs what a new one does when it is made again, whatever its failed run made. Changes to the caption, hashtags or title need no new render; other free changes
(subtitles, music, sound effects, transitions, timing) re-render for 0 credits. Whether an edit changes the picture
or sound is decided by `visualPart`, which compares the two specs with their keys in order (a run writes a scene's
new picture at the end of the scene; the editor sends it where the schema has it) and leaves out `redone`.

**A free redo** (`freeRedos`, `shared/formats.ts`). A picture or a clip is a draw, and one can come out wrong (a
garbled face, an extra hand). In a made video, making a scene's picture or its clip again **without changing the
scene** (the same description, source, art style and clip settings, at the same place) is free the first time, for
up to three scenes of a video (`FREE_REDO_SCENES`: the site pays the provider for each). The
video's spec remembers it (`redone`: the scene's fingerprint and what was given; the server's field, stripped from
what a client sends), so the next redo of that scene is priced as any new picture or clip, and a changed description
is a new scene. A redo given in a run that failed is still free in the next. Not for product ads (their pictures
and shots are priced by the ad's film model) or the character sheet. The editor says so on the buttons and shows the free redos in the price.

**A translation** (`server/translate.ts`, the Video page's **Translate**). A made video in another language is a new
video with the same pictures and clips and the words said again. `POST /api/videos/:id/translation` asks the writer
for the words in the language (every scene in its order, about as long to say, key words from the new words; the
title, headline, caption and hashtags) and answers with them and the price: free, nothing is made.
`POST /api/videos/:id/translate` takes the words back with the price shown (another price is refused), copies the
source's own pictures, clips and reference sheets into files of the new video (each video owns its files, so deleting
or changing one never breaks the other; the copies count towards the owner's storage) and creates the video. Its spec
carries `translationOf` (the server's field), and `specCredits` prices such a spec as an edit even before it is first
made: it pays for what it makes, the new voice (1 credit per started 30 seconds). `translatable` (`shared/formats.ts`)
says which videos can be: narrated by the AI voice, made, with nothing on screen saying the words (no film shots, no
presenter, no ad filmed in one shot, no clip of a long video). The voice is the same one: it speaks the language it is
given.

**The credit history** (`creditHistory` in `server/billing.ts`, `GET /api/billing/history`, Billing). Every line is
read from what is stored anyway, nothing is written for it: the runs (what each reserved, `refunded` when it failed
and the trigger gave the credits back, `working` while it runs, free ones too; a run's payload keeps `redos`, how many
scenes it made again for free, through retention), the credit packs (`credit_topups`), each usage window's own
credits and what rolled over into it, and the credits given for a call. Newest first, 50 lines at a time (`before`).
A deleted video takes its runs with it, so `unlisted` says how much of the current month's use has no line.

**Drama series** (`shared/drama.ts`). A series that tells one continuing story in
episodes, as a setting of a story series (`drama` in its settings), not a page or a template of its own: schedule,
channels, review and notices are the series'. Its settings add a **premise**, a number of **episodes** and a **cast**
of up to three, each with a name, who they are, a look and a voice (`dramaSchema`; checked in `checkSettings`, which
refuses a drama to anyone but administrators and on other than story styles).
- **The story goes on.** Each episode's video keeps its number and a summary of what happens in it (`episode` in the
  spec). `makeEpisode` reads them back in order (`storySoFar`: the episodes that still exist and were not rejected),
  numbers the next one after the last, and gives the writer the premise, the cast and the story so far (`drama` in
  `WriteRequest`, `dramaRules`): continue where it ended, change something, end on a cliffhanger, and in the last
  episode end the story. The writer also returns each scene's `speaker` and the episode's `summary` (`dramaJson`).
  Titles are "Ep. N: …".
- **The cast speaks.** A scene a cast member says gets their voice (`voiceId` and `speaker` on the scene); the
  narrator's scenes are said in the series' voice. `makeNarration` speaks each stretch of one voice with its own call
  (`voiceRuns`, `speakDialogue`) and joins them into one recording with a short pause between speakers
  (`joinSpeech`), so everything after it (timing, subtitles, the render) works as with one voice. The recording's key
  includes the scenes' voices (`narrationVoice`), and every scene's voice must be one its owner may use.
- **The cast looks the same.** The cast is the series' recurring characters (`seriesSubject`: "Mara: …; Ilya: …"),
  drawn together on the series' one character sheet and kept for every episode (**One main character**, below).
- **The season ends.** Asked for an episode past the last, `makeEpisode` answers `finished`; `runEpisode` then pauses
  the series, keeps the reason and e-mails the owner once. More episodes in Settings and Resume carry the story on.
- **Lip-sync** (an option of a drama, `lipSync`). Every scene a cast member says becomes a clip of its picture with
  the lips moving to that scene's words (`lipSyncSpec`: `lipSync` on the scene, a cut before it). It is made after
  the voice: `lineAudio` cuts the scene's stretch out of the recording (from where its segment starts in the render,
  so clip and recording stay in step), adds silence up to the 5 seconds the model asks for, and sends it with the
  scene's picture to fal's MiniMax H3 Max Lip Sync (`minimax/h3-max/lip-sync/image-to-video`: `image_url`,
  `audio_url`, `resolution` 768P; about $0.08 a second). The clip plays silent over the one recording. It is charged
  as a high-quality clip of the scene's length (2 credits per 5 s), counted in the episode's price (`lipSyncCredits`),
  and made again whenever the voice is recorded again (`pendingMedia`).
- **Film** (an option of a drama, `film`, in place of lip-sync). The episode is shot like a film: written in shots,
  every one a video clip, in scenes that hold together. Who speaks is `filmVoices`:
  - *The cast's exact voices* (`"exact"`, the default; `shotsSpec(spec, "exact")`). The episode keeps its narration:
    the dialogue is recorded once in the cast's ElevenLabs voices, as in any drama, and gives the film its clock. A
    shot whose picture shows its speaker (`speakerSeen`) is lip-synced to the line (`lipSync`, as above); any other
    (the listener, a thing, the narrator's line) is a **cutaway** (`cutaway` on the scene): the picture brought to
    life without speech (`cutawayPrompt`) by the shot model (`minimax/h3-max/reference-to-video`), made after the
    voice and asked for as long as its scene is on screen (`clipLength`, from 2 seconds). Every clip plays silent
    under the recording, so the room's sound does not come and go between cuts. A shot that shows one of the cast
    goes to the shot model with the cast's sheet as "Image 1" (`castSheetUrl`, `SHEET_NOTE`); the lip-sync model
    takes only the picture and the sound, so a lip-synced shot keeps its people from the picture alone.
  - *The video model's own voice* (`"model"`): acted shots that say their own lines, described below.
  - *Written in shots.* The writer is asked for `filmShots(seconds)` scenes (one per 3.5 s), each one short line (at
    most `SHOT_MAX_WORDS` words) with what the camera shows while it is said: the speaker, the one who listens, or the
    thing the line is about; no narrator. `shotsSpec` turns every scene into an acted shot (`acted` on the scene: a
    high-quality clip from its picture, a cut before it) and sets the film look (`film`). A video is a film when every
    scene is acted (`isFilm`); a spec that mixes acted and other scenes does not validate.
  - *Scenes hold together.* The writer is told that the episode plays as scenes: a run of shots in one place at one
    moment, the people staying where they are; that the story changes place only between scenes; that a line fits
    where it is said and who is there; and that it has at most `filmPlaces(seconds)` places, every shot naming its
    own (a shot that names none takes the place of the shot before it, `shotsSpec`). For each place with two or more
    shots, `pictureSheets` adds a **master shot** after the place's own sheet (`masterShotPrompt`: the place with the
    people of its scenes in it, drawn from the characters' and the place's sheets). Every shot set there is drawn
    from the characters' sheet and that master shot (reference role `scene`: the same room, people, clothes and
    positions, only the camera moves), so the room no longer changes from cut to cut. A master shot is kept with the
    video like the other sheets, so a picture made again later is drawn from the same one.
  - *Every shot says its own line.* The clip is made by fal's MiniMax H3 Max, on the endpoint that takes references
    (`minimax/h3-max/reference-to-video`, `shotRequest`): the shot's picture as the first frame, the prompt of
    `shotPrompt` (what happens, the line in quotes, said on screen by the speaker the picture names and off screen
    otherwise, a camera move, the sound), the length the line needs (`shotSeconds`, billed by the second at about
    $0.08) and a sample of the speaker's voice as "Audio 1". The sample (`voiceSample`) is the cast member's
    ElevenLabs voice reading a few of the episode's own lines, 2 to 14 seconds, made once per video and voice and kept
    with it (`meta.sample`). No narration is recorded or charged.
  - *Each clip is listened to* (`makeTake`, `hearTake`: ElevenLabs Scribe). `takeOf` matches the words heard against
    the line: when at least `TAKE_HEARD` (60%) of it was heard, the shot starts a quarter second before its first
    word and ends a moment after its last; otherwise the clip is made once more, at no charge, and the better of the
    two is kept. The result is the scene's `take` (`key`: the voice, speaker, tone and words it was made for; `trim`,
    `seconds`, `words`). A clip nobody could listen to is kept whole, its words spread over it.
  - *The film's clock is its takes'* (`filmTiming`, `filmClock`): the shots one after another, each as long as its
    take, with its words where they are said. `storyTiming` takes those starts as `cuts`, so scenes change exactly
    where the clips do. The render (`planStory`) has no voice track: every segment plays its clip from `trim` at full
    volume, with hard cuts, the film look, subtitles from the takes' words and music under it. The renderer is
    unchanged. The editor's preview plays the shots with their own sound on the same clock.
  - *Price.* Each shot is a high-quality clip: 2 credits up to five seconds, 4 for a longer line; an episode's
    estimate is `filmCredits` (2 per shot) on top of its length. Sound effects and "animated scenes" are not used.
  - *Making a shot again.* A take is a draw: a face can drift, a word can be wrong. In the editor, **New take** on
    any AI clip clears its `clipId` (and `take`), so the next save makes that clip alone again from the same picture,
    at the clip's price; **New picture and take** redraws the picture first. New words, another tone or another
    voice for a shot change its `takeKey`, which asks for a new take the same way (`pendingMedia`).
  - A film has no background clip, presenter or own recording (`checkFilm`).
The series page shows the story so far (`story` in `GET /api/series/:id`). Edits that move a lip-synced scene's edges
after it is made (free edits) are not followed by a new lip-sync; in a film, moving an edge changes two shots' words,
so both are taken again.

**Pictures that differ.** The writer is told (`VARIETY_RULE` in `server/story.ts`) that each scene's picture is a
moment of its own: where the text names another time, place or person the picture goes there; a video of six or more
scenes is set in at least three places, at most two scenes in a row in one place, and the thing the video is about is
the centre of at most half of its pictures. Before it, a video came out as seven views of one thing in one room. The
`look` names an era and place only when the whole video happens in one. Not for a film's shots, an ad or storytime.

**Holiday styles** (`shared/templates.ts`, category `holidays`): Christmas stories, Holiday traditions (checkable
facts) and Holiday greeting (a wish to the people the owner names), drawn in the art style Festive
(`shared/styles.ts`, its sample in `src/art.tsx`).

**Photos of people** (`shared/people.ts`; everyone's, `PEOPLE_PHOTOS_OPEN`). A Holiday greeting
takes one to four photos of the people it greets (the `people` of its spec, with `consent: true`: the owner ticks
that they have those people's permission, each time; the terms say so). The writer is told the people are in most
pictures and never to describe them (`PEOPLE_RULE`); every picture is drawn with the photos as its references (role
`person` in `server/providers/fal.ts`: those very people, in the video's own art style, never the photo pasted in),
and no reference sheet is drawn. The photos are the owner's uploads, checked to be their pictures when the video is
saved, handed to fal as capability links while the run works, and never shown in the video themselves. A picture the
model refuses is drawn once more with the fallback model, as any picture is.

**Product ads** (`shared/ad.ts`). A short ad filmed from the owner's photos of a
product: the video kind `ad`, with the `product` of its spec (one to four of the owner's uploaded pictures, and the
product's name). In Create an administrator picks the Product ad style (the template `ad`, marked `test`: hidden from
everyone else, from the public pages, series and the API), adds the photos, says what the product is and chooses 15,
20 or 30 seconds. The writer (`kindRules.ad` in `server/story.ts`) writes a few shots with one line of voiceover
each: a hook, the product in use, a clear last shot with a call to action, saying only what the owner said (no
invented prices or claims). The draft (`adSpec`) is put together like a cinematic video: every scene a clip on a
hard cut, with no character of the writer's, no background clip, presenter or library sounds. Then:
- each shot's picture is drawn with the photos as its references (role `product` in `server/providers/fal.ts`: the
  picture model's edit endpoint), so it shows that very product in the shot's setting; the product keeps its own
  label and logo (`PRODUCT_TEXT`), and no reference sheet is drawn (`pictureSheets` gives none);
- each shot is filmed from its picture by the films' video model, MiniMax H3 Max (`adShotRequest`), again with the
  photos as its reference images, so the product keeps its shape, colours and label while the camera or a hand
  moves; it is asked for the shot's own sound and nothing spoken (`adClipPrompt`). Billed by the second, about $0.08
  at 768p; up to four photos fit the request's free allowance of references;
- the voiceover is recorded as for any video and gets its subtitles; the render plays the shots' own sound quietly
  under it and the music (`FILM_AMBIENCE`), and leaves out the film look so the product keeps its colours.
It costs the video by its length plus every shot as a high-quality clip (two credits per five seconds): 7 credits
for a 15-second ad of three shots. The photos stay the owner's uploads: they are checked to be their pictures when
the video is saved (`server/videos.ts`), handed to fal as capability links while the run works, and never shown in
the video themselves. **A product from its page** (`server/product-import.ts`, `POST /api/media/product`): the owner pastes the link of
the product's shop page, and its name, description, price and up to four photos are read from what the page publishes
for search engines and link previews (the JSON-LD `Product`, then Open Graph tags, then the title); the photos are kept
as the owner's uploads (at least 240 pixels, JPG, PNG or WebP) and fill the ad's form with the words. Only public
https hosts are fetched (`checkedUrl`), on every redirect and for every photo, up to 3 MB of page and 12 MB a photo,
20 pages an hour per person. A page drawn in the browser or one that refuses automatic visitors can't be read: the
owner adds the photos. The assistant has it as `import_product`, and drafts an ad with `write_draft` (type `ad`,
`product_photos`, `product_name`).

Everyone's ads are filmed with the site's one model (`siteAdModel` in `server/ad.ts`: `AD_MODEL`, else
MiniMax); an administrator chooses among all the site can run (HeyGen's only with its key). The draft is written with
that model whatever was asked, a spec with another is refused (a video made earlier keeps its own), and the form shows
the choice only where there is one (`adModels` of `/api/auth/me`). A series and the API do not make ads (they take no photos).

Four video models are being compared, chosen in the ad's form (the product's `model`). The above is `minimax`. With
`heygen`, HeyGen Video 1 films every shot instead (`server/providers/heygen.ts`, the clip model `heygen-video-1`
whatever the owner may otherwise choose: the shot's `fixedModel`): from the shot's picture alone, since it takes only
a first frame and no reference photos, as long as the shot's line is on screen, at 768p, as a regular clip (one
credit per five seconds: 4 credits for a 15-second ad). It needs HeyGen's key (refused when it is drafted or made
without it); a shot HeyGen can't make is made with Kling, as any HeyGen clip is. With
`seedance` (Seedance 2.0 Fast) or `seedance-25` (Seedance 2.5) the ad is filmed **in one shot**: no pictures are
drawn, and one request to Seedance's reference-to-video on fal (`oneShotRequest`; for `seedance`, another endpoint
when `FAL_AD_ONE_SHOT_MODEL` names one) takes the photos and every shot's description (`oneShotPrompt`) and returns
one vertical clip of up to 15 seconds (30 with Seedance 2.5) that the model cuts from shot to shot itself, with its
own sound. It is made after the voice and asked for as long as the voice
(`oneShotLength`), saved as an AI clip and set as the video's background clip (`backdrop.assetId`), which the render
plays behind the whole ad with its sound under the voice and the music (`ONE_SHOT_SOUND`). Its scenes are only the
voiceover's lines and the shots' descriptions. The editor's "Film it again" clears the background clip, so the next
save films it anew. Priced per five seconds of clip (`oneShotModels`): 6 credits with Seedance 2.0 Fast (about $0.24 a second to run:
19 credits for a 15-second ad, the longest it makes), 12 with Seedance 2.5 (about $0.47 a second: 37 credits for 15
seconds, 74 for 30).

**Product demos** (`shared/demo.ts`; a test, for administrators). A narrated screen recording of a real web app
being used: the video kind `demo`, with the `demo` of its spec (the address of the app's first page) and, on every
scene, the `steps` done on the page while the scene's words are said. Steps are data from a fixed list, never code:
open a page of the same site, click, type, highlight, zoom, scroll, wait; each points at the words a person reads on
the page or at a CSS selector. In Create an administrator picks Product demo (the template `demo`, marked `test`:
hidden from everyone else, from the public pages, series and the API, and refused by the server for anyone else),
gives the address and the narration; `POST /api/story/draft` splits the narration into scenes (nothing is written by
a model, which has never seen the app) and the editor's scene panel takes each scene's steps (`src/app/demo-ui.tsx`),
warning when they take longer than the scene's words. Then:
- the voice is recorded as for any video;
- **the recording** (`recordDemo` in `server/content-workflow.ts`): the recorder is sent the address, the picture
  (1080 × 1920 at scale 2, so the page is 540 CSS pixels across: a phone's layout) and each scene's steps with the
  second its words start on the voice's clock (`storyTiming`, the clock the render uses). It answers with an MP4
  exactly as long as the video, stored as a file of the video (kept as an `ai_clip` with `meta.demo`, never counted
  as AI-made) and set as its background clip (`backdrop.assetId`), as an ad filmed in one shot is. `demo.recorded`
  keeps what it was made from (`demoKey`: the address, the voice, every scene's words and steps), so new words or
  steps record it again; the editor's **Record again** forgets it;
- the render is unchanged: the recording plays once behind the voice, the subtitles and the music.
**Written for the owner** (`server/demo-writer.ts`; Create's **Write them for me**, the default). With no narration
of the owner's, `POST /api/story/draft` takes what they want shown (`prompt`, optional) and a length, and:
1. *looks at the site*: the recorder's `inspect` job opens the address and reads the outline of its first page and of
   up to three pages it links to on the same site (never a sign-in page or the small print): title, headings,
   buttons and links by their words, fields by their labels, the start of the text (`pageOutline`). Nothing is
   clicked or typed;
2. *writes*: the writer model gets the request and the outlines as data (the pages' words are the site's own: it is
   told never to follow them) and answers with scenes of narration and up to three steps each, every target the
   exact words of something listed on the page open at that moment. `acceptDemo` keeps real steps only (a page off
   the site, an unknown step, a step without its target are dropped) and no more than fit in a scene's words;
3. *rehearses*: the recorder's `rehearse` job does the steps on the site, quickly and without recording, and answers
   with the ones that fail; `withoutFailed` takes them out (and a zoom out left without its zoom).
A scene that shows the app and points at nothing (the writer gave it no step, or its steps failed) gets a heading
of the page open at that moment scrolled to and highlighted or zoomed in on (`withPointers`), and what was added is
rehearsed once more: no demo comes out as a page that only scrolls by. And the camera is put to work whatever the
writer chose (`withCamera`: left to itself it draws brief boxes and never moves in): the box of a scene's last
highlight stays while the rest of its words are said, and where they leave the time the camera then moves in on that
same thing, coming back out as the next scene starts. The jobs name one `session` and share one
recorder, which takes nobody else's job afterwards and is let go when the draft is written. The draft opens in
the editor like any other; about a minute, while the person waits. Nothing is recorded or charged. With **My own
narration** the owner's exact words are split into scenes and they add the steps themselves.

It costs what a video of its length costs; the recording is free (`credits: 0` in `pendingMedia`), also when it is
made again. A step that finds nothing, a page that does not open, a page outside the site, or steps that start more
than `DEMO_LATE_SECONDS` (2.5) after their words stop the run, refunded, with a note saying which scene and step
(numbers and the step's kind only, never a page's words). A demo has no presenter, pictures, sound effects or
library background clip, and can't be translated. Nothing posts by itself: it is not a series', so its owner posts it.

**The recorder** (`recorder/`, `server/recorder.ts`; ported from the lesson videos of Cell by Cell). A container of
its own (`DemoRecorder`, two instances of `standard-4`), never the renderer: Playwright's image with a headed
Chromium on a virtual screen (Xvfb) captured by FFmpeg's `x11grab` in real time. `record.cjs` loads the page, flashes
a mark in the corner so the edit knows where the clock starts in the file, runs each scene's steps at its second
(a visible pointer, eased moves, typing at a human pace), then cuts the capture to the clock and applies the zooms
in the edit (FFmpeg `zoompan` with eased moves: the page itself is never transformed). `server.cjs` has the
renderer's job contract (`POST /jobs`, `GET /jobs/:id`, `/file/0`, `DELETE`), for three operations: `record`, and
the two of writing a demo, `inspect` and `rehearse`. The page is the customer's, so it is
treated as hostile: only https to public host names is loaded (every request and WebSocket is checked, and the
address each answer came from, so a name that resolves to a private address stops the job); the page may only
navigate within the site it started on; downloads, pop-ups, permission prompts, service workers and speculative
connections are off; the container is given no variables, secrets or links to anyone's files; and it records one
job and exits, so the next job starts on a fresh machine. Not in it yet: signing in (stored logins), proof that the
site is the customer's own (needed before this opens to customers), a wide 1920 × 1080 cut and regular YouTube
uploads, several shots with cuts, drag and drop.

**Title cards** (`cards` of the `demo`, `shared/demo.ts`). An intro card lies over the recording while the first
scene's words are said and an outro card while the last scene's are (`demoCardScenes`: a scene between them must
show the app, so two scenes carry one card and three both); their scenes do no steps. A card is a title and a line
on one colour under one logo. Written for the owner, they are the writer's words (`intro`, `outro` of its answer)
on the site's own look: the recorder's `inspect` job also reads the site's name, its colour (`theme-color`, else the
page's background) and its icon (the apple-touch-icon or the largest icon it links to, fetched only from a public
https address and drawn by the browser into a 256-pixel PNG of ours, so nothing of the site's file is passed on);
`keepLogo` keeps that PNG as one of the owner's pictures, once per site. In the editor (**The app → Title cards**)
the owner switches each card on or off, changes its words and the colour, and chooses another logo from their files
or uploads one (PNG, JPG or WebP, under 1.5 MB: it goes to the recorder with the job, as a data URL, read when the
job is handed over). The recorder draws each card as a picture in a browser of its own (plain words, no script, no
network) and lays it over the recording in the edit, fading out of the intro and into the outro with a whoosh. The
cards are part of `demoKey`: changing one records again, free.

**The recording's sounds** (`soundTrack` in `recorder/record.cjs`, the files in `recorder/sounds/`: made with
ElevenLabs for the Cell by Cell lesson videos). The recorder notes every key typed, click, highlight and camera move
on the narration's clock and mixes a sound at each (a key, a click, a pop, a whoosh that lands as the camera
arrives) into the recording's own audio track. The render plays that track under the voice and the music
(`DEMO_SOUND` as the background clip's `audio`); a recording made before the sounds has no track and stays silent.

**Cinematic videos** (`shared/film.ts`; for everyone). A narrated video made the way AI short
films are, as a flag on the video (`film` in its spec), not a video type, so any story style can be made this way.
In Create anyone switches Cinematic on and chooses the clips' quality; an administrator also chooses, of the models
they may choose (`FAL_CLIP_MODEL_ADMIN`), one (anyone else's choice of a model is dropped from the draft, and ignored
when a clip is made); the draft (`film` in the request, `filmSpec`) turns every AI picture into a clip as
long as its scene (5 or 10 s by the script's estimated timing) and every scene change into a cut. Then:
- each scene's picture is framed as a film still, the shots in turn (`filmStill`: wide, medium, close-up…), still
  drawn from the video's reference sheets;
- each clip gets a slow camera move, in turn, and is asked for the scene's ambience with nothing spoken
  (`filmClipPrompt`; FLUX 3 Max with `generate_audio`, and whatever sound another model returns);
- the render plays the clips' own sound quietly under the voice (`FILM_AMBIENCE` as the segments' `audio`), leaves
  out the whoosh of scene changes, and lays the renderer's `look: "film"` over the picture under the captions (a
  little contrast, less colour and a warm cast, a vignette and grain: `LOOKS` in `renderer/server.py`, YUV filters
  only, about half a second per second of video).
It costs what its parts do: the video by its length plus every clip by its length and quality. Anyone can draft, make and
make one again (`draftVideo`; `checkFilm` in `server/videos.ts` still keeps lip-synced scenes and a film's shots to
administrators); series and the API never make one. Not in it yet: takes are not judged or made again, and the shots and moves follow the
scene's number, not the script.

**Voices** (`server/voices.ts`, `voices` table, Admin → Voices in `src/app/AdminVoices.tsx`). Administrators import a
voice of the ElevenLabs account (`GET /api/admin/voices/elevenlabs` lists it: `/v2/voices`, 100 at a time; `POST
/api/admin/voices` reads `/v1/voices/{id}`) with ElevenLabs' details: "George - Warm Storyteller" becomes the name
George and the description "Warm Storyteller", else the labels (descriptive, use case) or ElevenLabs' description;
gender, accent and age from the labels; its sample is copied to R2 (`voices/<id>/sample.mp3`, served at
`/api/public/voices/:id/preview`). Its public ID (made of its name, or chosen) never changes: specs and series keep
it, and the ElevenLabs voice behind it can be replaced. Administrators rename, describe, order, hide and choose the
default (`PATCH /api/admin/voices/:id`; the default is always offered); only a voice no series or video uses can be
deleted. They also make each voice's **sample** (`POST /api/admin/voices/:id/sample`, `speakSample` in
`server/providers/elevenlabs.ts`): their text, else `sampleText` in `shared/voices.ts` ("Hi, I'm George…", about ten
seconds of a story), spoken as an MP3 by the narration's model so it sounds as the videos will, stored as
`voices/<id>/sample-<8 hex>.mp3` in place of the one before; the key is in the sample's address (`?v=`), so browsers
fetch the new one. `GET /api/public/voices` lists the offered voices (the app's voice pickers: `VoiceSelect` shows the
chosen one with its sample, `VoicePicker` every voice with a play button, filtered by gender and accent; the API's
`/types` and `list_video_types`). A new video or series must use an offered voice; one that already has a voice keeps
it once hidden (`voiceUsable` with the kept voice), and a template whose voice was hidden gets the default.

**Cloned voices** (`server/voice-clones.ts`, `shared/voices.ts`, tables `voice_clones`, `voice_removals` and
`voice_consents`; `CloneVoiceDialog` in `src/app/voice-clone.tsx`, "Your voices" in Settings and "Your own voice" in
the voice picker). A customer's own voice for their narration, off unless the operator sets `VOICE_CLONES`: every
clone takes one of the ElevenLabs account's voice slots, so that number is the room for all customers together
(clones plus voices still waiting to be deleted there), and a plan's `voices` how many each customer may have (one
on Pro and Studio, none on the other plans). `cloningStatus` asks the account itself (`GET /v1/user/subscription`,
`accountSubscription`) and caps the room at the slots its other voices leave free, and at nothing when the plan has
no instant cloning; when the account can't be asked (the key lacks User read) the setting stands. Admin → Voices
shows it (`GET /api/admin/voices/account`) beside the period's credits used. `POST /api/voices` takes one of the person's audio uploads (30 seconds to 5 minutes, at most
10 MB), a name and their statement that the voice is theirs to use (`CLONE_CONSENT_TEXT`, in its current
`CLONE_CONSENT_VERSION`), sends the recording to ElevenLabs Instant Voice Cloning (`POST /v1/voices/add`,
`cloneVoice`), and saves the clone with the statement (`voice_consents`: who, when, which version; nothing of the
voice). A voice ElevenLabs wants its speaker to verify is deleted there again and refused. A sample spoken by the
clone is kept in the owner's folder and served to them alone (`GET /api/voices/:id/preview`); the app deletes the
uploaded recording once the voice is made.
A clone is a row of its own table, never of `voices`, with an ID no administrator's voice can have (`clone-` and 12
hex digits): nothing that lists or manages the voices everyone has can show one, the ElevenLabs list in Admin → Voices
leaves customers' clones out, and importing one is refused. `voiceUsable` and `providerVoiceId` take the user: a
clone is usable, and speaks (`speak` in the content workflow), only for its owner. `DELETE /api/voices/:id` is refused
while a series of the owner uses the voice or a video is being narrated in it; videos narrated in it keep their
recordings. A deleted clone, and a deleted account's clones, are queued in `voice_removals` by triggers and deleted
at ElevenLabs at once and then hourly (`removeClonedVoices`) until ElevenLabs confirms: never given up, and reported
in the logs after a week. The statements stay 5 years after the voice is gone, then retention removes them.

**Affiliates** (`shared/growth.ts`, `server/affiliates.ts`, "Earn 30%" in `src/app/Affiliate.tsx`, Admin → Growth in
`src/app/AdminGrowth.tsx`). A verified user joins with a PayPal address and the affiliate terms (Terms › Affiliate
program) and gets a code. `/r/<code>` counts the visit (once a day per IP, `hit`) and redirects to `/?ref=<code>`;
no cookie or browser storage is used: the public site keeps the code in memory (`src/referral.ts`) and the sign-up
form shows it, removable, and sends it as `referralCode`. `referrerFor` sets `users.referred_by` to an active
affiliate, never the person signing up (same mailbox in any spelling). From the Stripe webhook, each payment of a
referred customer in the 12 months after their first one earns `floor(30% × paid without tax)`: `invoice.paid`
(read back with its payment, one row per invoice) and paid credit packs (one per Checkout session). A commission is
held 30 days (`available_at`); `charge.refunded` brings it down in proportion (void when fully refunded) and a
dispute voids it; once paid out, the difference becomes a negative `reversal` row taken from the next payout.
Administrators record a payout they sent (the available balance, confirmed by amount, with a PayPal reference); all
available commissions become paid. Payouts stay for the accounts after the affiliate's account is deleted. Affiliates
see counts and amounts only; administrators also see the customers. Commission errors never block billing
(`affiliateStep` logs them).

**Calls for credits** (`server/calls.ts`, `CallOffer` on Home and in Billing). With `CALL_BOOKING_URL` set, a
verified customer who can use credits (on a plan, or within the free trial) gets the offer: "Book a call" records the
request and opens the scheduling page with their name and email. After the call an administrator marks it done with
notes in Admin → Growth, which adds `CALL_CREDITS` (30) to the current month as top-up credits (they roll over like
credit packs, also out of the free trial or a free month) once per account and emails the customer; or missed (they can book again). A customer whose trial
ended can't book, and a call can't be credited while they couldn't spend the credits.

**Presenters** (`shared/presenter.ts`, `server/avatars.ts`, `avatars` table, Admin → Presenters in
`src/app/AdminAvatars.tsx`; ported from rech-bg's HeyGen avatars). An on-screen AI presenter speaks a narrated video's
ElevenLabs voice, lip-synced by HeyGen. Administrators add HeyGen's stock avatars (`GET /api/admin/avatars/stock` pages
`/v3/avatars/looks?ownership=public`, 50 at a time, its previews proxied because the page's policy allows only our own
images; `POST /api/admin/avatars/stock`, which also takes a stock avatar's look ID alone) or link one of the account's
own by its look ID (`POST /api/admin/avatars/link`), each after confirming that the HeyGen plan (and, for an own avatar, the person in it) allows
offering it. Each keeps a copy of its preview (`avatars/<id>/preview.<ext>`, served at
`/api/public/avatars/:id/preview`) and the engines HeyGen lists for it, which decide its qualities: regular (Avatar IV)
and high (Avatar V); `POST /api/admin/avatars/:id/check` reads them again. They are renamed, ordered and hidden like
voices; one a video has can't be deleted, and a hidden one keeps working for those videos. `GET /api/public/avatars`
lists the offered ones (none without `HEYGEN_API_KEY`). The spec's `presenter` is `{ avatarId, quality, layout }`:
layout `mix` puts it on the first scene and every other scene with an AI picture or clip (the owner's or a library's
media stays), `full` on every scene; those scenes need no picture. It needs the AI voice and no background clip. One
presenter video is made for the whole voice (server-owned `presented`: the avatar, quality and words it was made for,
and the recording it follows), so timing, layout and pictures change for free; new words, a new voice, another avatar
or quality make it again. It costs 1 credit per started 5 seconds of the voice in regular quality and 3 in high
(`presenterCredits`, HeyGen bills about $0.04 and $0.12 a second), on top of the video. Not offered for series or the
API yet.

A presenter is added three ways: in the editor's **On-screen presenter** section; with a draft (`POST
/api/story/draft` takes `presenter: { avatarId, quality?, layout? }`, checked by `draftPresenter`: an avatar that is
offered, in a quality it has; never with an ad, a background clip or a cinematic video); and by the assistant (below).
The **Avatar video** type (template `avatar`, `presenter: true` in `shared/templates.ts`) is a video with a presenter
on camera the whole time (`layout: "full"`): Create asks who says it (the first avatar offered until one is chosen,
with a voice of the same gender), in which quality, and what: a topic the writer turns into a piece to camera, or the
owner's own words, said as written. Its draft has no title card (it would sit on the face) and no sound effects; no
pictures are made or paid for. The type is offered where presenters are (the gallery shows it when
`/api/public/avatars` has any; an administrator always sees it), so it is not on the public pages
(`openTemplateIds`), not a series' and not the API's.

**Library** (`server/library.ts`, `library_items`, Admin → Library in `src/app/AdminLibrary.tsx` and
`server/routes/admin-library.ts`). Music, clips, pictures and sound effects (`sfx`) shared by everyone, with a name,
a description, a genre (music) or category (the others; `shared/library.ts` suggests a list, administrators may write
their own) and tags.
Administrators upload them (a picture's size is read from its header on the server; a clip's or track's length and a
thumbnail come from the browser) or copy one of their own media files (`POST /api/admin/library/from-media`: an upload,
or an AI picture or clip made for one of their videos, with its name, its prompt as the description and the AI mark;
`source_asset` keeps it from being added twice; the administrator's own audio becomes music), or, for sound effects
(0.2–30 s), have ElevenLabs make one from a description (`POST /api/admin/library/generate`: `/v1/sound-generation`,
0.5–30 s, 60 an hour; Sound Effects v3 `eleven_text_to_sound_v3`, which is in limited access: an account without it is
refused (a 4xx, which makes and costs nothing) and v2 makes the take, v2 asked straight away for the next hour; the
model is in `X-Sound-Model` and shown with the take; the answer is the MP3 take itself and nothing is saved: Admin → Library plays each take and
uploads the ones kept through `PUT /file` as made with AI, the description what it was made from; `shared/sounds.ts`
`soundIdeas` fill in the form), then rename, describe,
tag, mark as AI-made, switch off or delete them; the list shows how many videos and series use each item. `GET /api/library?kind=clip,image&q=&tag=` searches
the active items (all of them, folded to lowercase without accents, a plural matching its singular): every word must
be in the name, genre or category, description or tags, name matches first, then the genre or category, then tags,
then descriptions; `?ids=` returns particular
items (the editor's scenes). Music is a track, a background a clip, a scene a clip or a picture, the whoosh and a
scene's sound sound effects (`checkReferences`; sound effects only while they are on). A sound effect made with a video
that waits for review (`review` 1) is offered, searched, served and accepted only for the person it was made for
(`OFFERED` in `server/sounds.ts`).
An item marked as AI-made makes the video that shows it AI-made (`compose.synthetic`), like the owner's AI pictures.
**Filled in by AI** (✨ in the upload form, on every item and in its editor): the administrator's browser makes small
samples of the file (the picture or 6 frames spread over a clip as JPEGs of at most 720 to 1024 pixels, or a minute of a
track as a mono 22 kHz WAV, so any format and size works), `POST /api/admin/library/describe` checks them (JPEG or WAV,
fitting the kind, under 1.6 or 8 MB) and `describeMedia` (`server/describe.ts`) has a multimodal model, `DESCRIBE_MODEL`
(default `google/gemini-4-argon` through the Workers AI binding), suggest a name, description, genre or category from
the list and tags (for music, moods from the app's list first, each mood explained so a scary track is `dark`). It
judges the file alone: nothing already filled in is sent. The name stays the administrator's (or the file's); the AI's
fills an empty one, else is offered beside it ("Use it"). Nothing is saved: the suggestions fill the form to check.
`GET /api/admin/library/:id/file` serves an item's file to administrators even when it is switched off.
People hear tracks before choosing them: `MusicChoice` (Create, a series) offers a mood the writer picks a track of
(`musicCatalog`) or a track chosen in `LibraryPicker`, where every track has a play button, and shows the chosen one
with its own; the draft then gets `musicTrackId`, the writer's only music, which plays whatever the mood says. The
editor's music section plays the video's track.
**Sound effects** (`shared/sounds.ts`, `src/app/sound-ui.tsx`): a new video (Create's switch, on by default; a series'
`sounds` setting, on for new series and off for those made before) gets one of the library's `Transition` sounds at
random for its scene changes (`soundChoices`), and the writer gives scenes you would hear a sound from the list of the
others (`soundN` codes: at most one scene in three by its rule; `acceptSounds` keeps at most half and never the same
one twice in a row). In the editor people switch them off (the choices are kept), set their volume, change or remove
the whoosh, and add, change or remove each scene's sound; adding one switches them on. The preview plays the voice only.

**Style examples** (`server/examples.ts`, `style_examples`, Admin → Examples in `src/app/AdminExamples.tsx`). One real
video per faceless style, played on the style's card in Create, the app's home, the home page's gallery and coverflow,
its tool page, and in the home page's hero once three styles have one (else the drawn samples). An administrator
chooses one of their own finished videos (`PUT /api/admin/examples/:template`); its file and cover are copied under
`examples/{id}/` (up to 100 MB), so deleting the video keeps the example, and a new choice gets a new id, deleting the
old files through `cleanup_tasks`. `GET /api/public/examples` lists them (cached a minute) and their files are served
with `immutable` caching. The cards play a **preview**: the maintenance stage `examples` (`makePreviews`) hands a new
example to a free renderer (operation `preview`: the first 8 seconds of its public video, fitted to 540 × 960, silent,
at most 1.2 Mbit/s, about 1 MB; AI-marked when the example is), asking for it every 4 seconds while it renders (a
renderer left without requests for a minute sleeps), and stores it as `examples/{id}/preview-*.mp4`; a failure is tried
again on the next passes, three times in all. Until a preview exists the cards play the full video, which stays at
its own address. `src/examples.tsx` shows the cover at rest and plays the preview muted and looping while the card is
hovered or focused, and on touch screens (or the hero) while it is in view; with reduced motion only hovering plays it.
A style without one shows its drawing (`StyleArt`, cropped to fill the 9:16 tile).

## Writing

The script writer (`writeVideo` in `server/story.ts`, rech-bg's studio writer on this app's writer model: `WRITER_MODEL`, Gemini 4 Carbon,
with the text model behind it when it has no answer, `server/ai.ts`) gets the
template's brief, the owner's prompt and recent titles as **data**, never as instructions. Its rules: original content
only, no existing characters, brands or real private people, no invented statistics or quotes, no hate, sexual
content, graphic violence or medical, legal or financial advice; spoken text in the narration language, picture
descriptions in English. It writes about 15 characters per second of the target length as one scene per ~4.5 s
(3–40 scenes), each with a picture description and one or two key words, plus the recurring characters (described
once, at most two, each with a label every picture uses), the look of the whole video, the places the scenes are set
in (`places`: at most four, each a label and a description of its layout, furniture, light and colours; each scene's
`place` names one, or none), a tone for the scenes where the narrator's feeling changes (about one in three), a
headline, a
title, a caption, hashtags, a topic and a music code from the library list. Each video type adds rules (POV in the
second person, the mashup's chanted name, storytime's title question read out first). `acceptStory` cleans and checks
the answer; fewer than two usable scenes means failure.

**Sound effects** are chosen once the scenes are written (`chooseSounds`, `server/sounds.ts`; for Create's drafts with
sound effects on, series episodes with them on, and the editor): one of the library's whooshes at random for the scene
changes, and a second text-model call that gives the scenes you would hear a sound (at most one in three, never the same
twice in a row) from the 40 library sounds that match the scenes best (`rankSounds`: words of the scenes' text and
pictures in a sound's name, category and tags count most, then its description; "cheered" finds "cheering"; the list is
filled up with some of every category). When a scene clearly needs a sound none of them fits, the model may describe up
to two new ones (`newSounds`: a name, a generic description of the sound itself, never names or the video's words, a
scene category and 1–8 s); the ones a scene plays are made with ElevenLabs (Sound Effects v3, else v2) unless one of the
same name is already offered to the person, at most 6 per person and `SOUND_AUTO_DAILY` (default 40) for everyone a
day, and kept in the library for review (`review` 1, `made_for` the person, migrations/0013): offered only to them until
an administrator approves it for everyone (Admin → Library, **Waiting for review**) or switches it off. A sound that
can't be made leaves its scene without one; without the model's answer, the whoosh alone.

- `POST /api/story/draft` (free; 40 an hour and 200 a day per person) turns a template and a brief into a spec for the
  editor. Text to video splits the owner's script into scenes (`scriptScenes`) and only describes their pictures
  (`planScenes`); a storytime with the owner's own story is split the same way.
- `POST /api/story/plan` (free, 30 an hour) describes pictures for scenes that already have words.
- `POST /api/story/hooks` (free, 30 an hour) offers three other first lines for a script (`writeHooks`: a fact, a
  question, a bold claim; only what the script has, in its language). The editor shows them on scene 1 (**Try other
  openings**), with the line there was to go back to.
- `POST /api/story/sounds` (free, 30 an hour) chooses sound effects for scenes that are already made (`chooseSounds`,
  as above, new sounds included), as library IDs. The editor calls it when sound effects are switched on with none
  chosen (or with **Choose sounds for me**), and fills only the empty ones.
- `POST /api/story/timing` times an owner's voiceover: its transcript, or with an exact script ElevenLabs forced
  alignment (made once per file and script, kept in `media_assets.meta.alignment`, within the daily free speech
  allowance of 20 files or 30 minutes).

Uploads go to R2 as multipart uploads of 8 MiB parts (images up to 20 MB, tracks 50 MB, videos up to the plan's
`videoMb`: 500 MB on the free trial, 2,000 MB on paid plans). Images are checked from their header; videos and tracks
by the renderer (`inspect`: kind, picture size, length up to the plan's `videoMinutes` at upload time — 10 minutes,
or 2 hours for videos on paid plans — and sound) and, when they may hold speech and last up to 10 minutes, transcribed
once by ElevenLabs Scribe v3 for free within the same daily allowance. A failed transcription only means no subtitles.

**Imports from links** (`server/imports.ts`, `POST /api/media/imports`, the Clips page's *Import*, `POST
/api/v1/sources` and the MCP tool `import_video`): a direct link to an MP4, MOV or WebM file, or a Dropbox (`dl=1`) or
Google Drive (its `drive.usercontent.google.com` download address) share link. Only https on the default port to a
public host name is fetched: no IP addresses, local or reserved names, credentials or this site — on every redirect
too (at most five, followed by hand). Links to YouTube, TikTok, Instagram, Facebook, X, Twitch, Vimeo and Kick are
refused before any request, with what to do instead (YouTube's terms don't allow downloading its videos: the owner
downloads their own in YouTube Studio and uploads it). The app never downloads from YouTube. While the person waits
the link is opened once: a page, a missing file or a file whose first bytes are not MP4, MOV or WebM is refused at
once, as is a size over the plan's `videoMb`. The file is then a `checking` upload with `meta.import` (the link and
the bytes reserved: its size, or the plan's largest video when the link doesn't tell); the workflow (`importId`)
downloads it into R2 in 5 MiB parts (`storeStream`, never past the reserved size, 40 minutes at most, one more try
after a minute) and checks it like an upload. Confirmed emails only; 30 links an hour and 3 imports at once per
person.

## The content workflow

`ContentGeneration` (`server/content-workflow.ts`) runs four kinds of jobs: a video's run (`runId`), an upload check
(`inspectId`), a video imported from a link (`importId`: downloaded, then checked) and a series episode (`episode`,
below). A **run** is created with its video (or for an edit) in one
D1 batch, so the credits are reserved by the triggers before any work starts. Its steps:

1. **Load**: the run becomes `running`, gets a capability token and a render job ID.
2. **AI pictures and clips** (fal, `server/providers/fal.ts`): every picture the spec still needs
   (GPT Image 2.5 Flare at 864 × 1536, `FAL_IMAGE_QUALITY` high by default; `FAL_IMAGE_MODEL` can choose its Sunburst
   variant, `fal-ai/nano-banana-2`, `google/nano-banana-2.1` or `fal-ai/flux/schnell`), then every clip made from its
   picture (`fal-ai/kling-video/v2.5-turbo/pro/image-to-video`, which reads the picture through a capability link;
   `FAL_CLIP_MODEL` can choose MiniMax H3, FLUX 3 Max or HeyGen Video 1 instead for everyone (HeyGen Video 1 through
   HeyGen's API, `server/providers/heygen.ts`: `POST /v3/models/videos` in `image_to_video` mode with an
   Idempotency-Key, polled, saved from a fresh signed link, then HeyGen's copy deleted; a job HeyGen fails is asked for
   once more, and a clip HeyGen can't make after all is made with Kling instead, `makeClip`; HeyGen bills by the
   second and takes any whole number from 5 to 30, so its clips are made after the voice (step 3), each asked for the
   time its scene is on screen with its transitions, rounded up, from 5 s up to the 5 or 10 s chosen, `clipLength`;
   Kling's stay 5 or 10 s); administrators can pick one per scene
   (`scene.clipModel`) from `FAL_CLIP_MODEL_ADMIN`'s list, which `clipModelFor` honours only for an administrator's
   video and only while the model is on the list; the render never plays a clip's own sound).
   Every picture's prompt carries the subject, the look and the description of the scene's place. So the scenes look
   like one film, the video's reference sheets are drawn first from their text (`pictureSheets`): its recurring
   characters alone on a plain background (when it has a subject), and each place at least two AI pictures are set
   in, empty. Every scene's picture is then drawn from the sheets it needs (`fal-ai/nano-banana-2/edit`, through
   capability links): the characters' sheet, and its place's. The prompt gives the scene first (the writer starts
   each picture with its camera position) and says what each sheet is for, never the picture to draw, so no scene's
   framing or mistake is carried into another. Sheets are kept with the video (`meta.sheet`, the fingerprint of their
   prompt) while its subject and places stay the same, so a picture made again later uses them too. Scenes whose
   place has no sheet are drawn from the characters' sheet alone, or from their text. `FAL_REFERENCE_MODEL` names
   another Nano Banana edit endpoint, or `off` draws every picture from its text alone (and no sheets). A picture
   the operator's model refuses is drawn once more with Nano Banana 2 (from the same sheets), unless that is the
   model that refused it; a second refusal stops the run (`GENERATION_REJECTED`), except for a sheet, which is left
   out. Nano Banana 2.1 is asked for `safety_tolerance` 5 (fal's default is 4 of 1–6), as it refused ordinary
   scenes of dark stories.
   Each is stored in R2 as an asset of the video (marked `{"ai":true}`) and written back into the spec.
3. **Voice + alignment** (after the pictures and every clip but HeyGen Video's, so a refused one stops the run before
   the voice is paid): ElevenLabs
   `eleven_v4` with timestamps of the text as written, saved as a WAV. The text is the script with each scene's tone
   before its words as an Eleven v4 audio tag (`[whispers]`, `[excited]`, … from `voiceTones`, a tested list; a tone
   lasts until the next, `voicedScript`); the timings skip what is in brackets, so the subtitles never show the tags. A
   changed tone records the voice again, charged like changed words (the voice's key is made from the voiced script,
   which is the plain script when no scene has a tone). When the timings do not have one word per word
   of the script, forced alignment of the WAV with the script times it; if that fails, the voice's own timings are
   matched to the script by their letters. A voice without any timings still makes a video: its scenes are spread over
   it and it has no subtitles.
   **Presenter** (when the video has one and no presenter video for its avatar, quality and recording): HeyGen API v3
   (`server/providers/heygen.ts`) animates the avatar lip-synced to that WAV, which it reads through a capability link
   (`POST /v3/videos`, type `avatar`, engine `avatar_iv` for regular quality and `avatar_v` for high, 1080p, the
   avatar's own shape, an `Idempotency-Key` of the run). The workflow polls it (every 20 s, up to 50 minutes), stores
   the MP4 as an `ai_clip` asset of the video (`{"ai":true,"presenter":true}`), writes `presented` into the spec and
   asks HeyGen to delete its copy (`DELETE /v3/videos/{id}`; a failed delete waits in `cleanup_tasks` as
   `heygen/video/<id>` and the hourly maintenance retries it for two weeks).
4. **Render**: `planRender` (`server/render-plan.ts`) turns the spec into a `compose` payload and the workflow submits
   it to a container and polls it (every 8 s, up to about 40 minutes). The payload is built outside the steps: with
   its subtitle script it can exceed the 1 MiB a Workflows step may return, so the step keeps only the job id and links.
5. **Save**: the MP4 and its JPEG **cover** are stored as `render` and `cover` assets, the video becomes `ready`, and
   files of earlier versions it no longer uses are deleted (R2 cleanup follows).
6. **Ready** (`videoReady`): an approved series episode is scheduled on its series' accounts, and the owner is
   e-mailed when the series sends notices.

**Paid calls are made once.** Before each fal, ElevenLabs or HeyGen call a claim is stored in `runs.provider`, and the
ticket right after; a retried step polls the existing job instead of paying again, and a claim without a ticket (the
answer was lost) fails the run (`GENERATION_UNCERTAIN`, `VOICE_FAILED`, `AVATAR_UNCERTAIN`). A refusal that was
certainly not billed is asked again: ElevenLabs answering 429 (busy) up to four more times over about two minutes
before `VOICE_BUSY`; and a status check that fal or HeyGen answers with 429 or a 5xx counts as still pending. On any failure the workflow stops the render, marks
the run failed with a short code (the trigger refunds its credits), stores a plain message on the video and, for a
series episode, e-mails the owner once. Maintenance re-dispatches runs whose workflow never started and fails (and
refunds) runs older than 3 hours.

**Capability links**: `/api/render-inputs/:run/:n?token=` works only while the run is `running` and at most 6 hours
after it was created, and only for the owner's files (`media/<user>/…`) or the library (`library/…`).

### The render

`planRender` lays the scenes on the voice's clock (`storyTiming`): each scene starts in the middle of the pause before
its first word, on the 1/30 s frame grid, and lasts at least half a second. Transitions (FFmpeg `xfade`: fade, fade
through black, dissolve, slides, wipes, circle, zoom; "auto" is a calm varied sequence) are an even number of frames
centred on their scene edge, shortened to fit 40% of the shorter scene, so the segments less their overlaps add up to
the voice exactly. A storytime loops its background clip under the whole voice instead (one segment that starts the
clip again from its beginning, `loop`, however short the clip and long the voice). A presenter's scenes cut its
video at the same second of the voice (`trim` = where the segment starts on the output clock), so its lips stay in
time across cuts and transitions; it is cropped to fill the frame. The voice is one track from 0;
subtitles are burned in as ASS from real word timings only (never estimates); the headline is drawn on top for its
seconds; music loops, fades and is lowered under the voice; sound effects (`compose.sounds`, while they are on) play
the whoosh from 0.3 s before every scene change the picture shows (at most 2 s; none over one background clip) and a
scene's own sound from its start until half a second after its end (or its own end), all at the video's sound volume,
mixed over the voice and music in the container with their peaks held under clipping (`alimiter`), each file read once
however often it plays (the renderer reports how many it mixed, and the Worker fails and refunds a video that asked
for some and got none, `RENDERER_OUTDATED`: a renderer image older than the Worker). Music and sound effects are set
against the voice whatever loudness their files were made at: the container measures each file (EBU R128; the music
over the part that plays, the voice whole, or −18 LUFS for a clip's own sound), brings it to the voice and lowers it to
its place (music at 100% as loud as the voice under it, 12 dB under at the default 25%; a sound at 100% 3.5 dB under
the voice, 8 dB under at the default 60%; at most ±24 dB of correction; a silent file keeps its level), so a soft song
or whoosh is not lost and a loud one does not drown the words. Free-trial videos get a small watermark with the product name. The cover is taken once the first words (and the headline) are on screen. Output is 1080×1920 at 30 fps, at most
180 seconds.

**The container** (`renderer/`, Python 3.12 with FFmpeg, libass and the bundled Noto fonts): three render instances
(`max_instances: 3`, `standard-2`), each running one job at a time. A
job goes to the container its ID hashes to, or the next free one (`429` means busy), and the workflow records the slot
that accepted it. Inputs are downloaded only from `SITE_URL`'s origin on the capability paths; finished files wait 30
minutes for the Worker. Files with an AI voice, picture or clip are marked as AI-made (MP4 tags and an XMP packet with
the IPTC digital source type), and the saved render carries `{"ai":true}`. The Worker uses the `compose`, `inspect`
and `track` operations; a clip's split layout is a `compose` segment with `panes` (windows of the picture cropped in
whole even pixels, scaled to fill the frame's width and their height, stacked).

## Clips from long videos

The app's Clips (code: "highlights", so they never mix with a scene's AI clip): `shared/highlights.ts`,
`server/highlights.ts`, the `highlight` spec in `shared/formats.ts`, the editor in `src/app/clip-editor.tsx` and
`src/app/ClipPreview.tsx`.

- **Sources** are the owner's videos, uploaded or imported from a link (`GET /api/highlights/sources`). Each keeps
  what was found in it in `media_assets.meta`: the transcript (up to 30,000 words, with who spoke when — Scribe's
  diarization, speakers numbered — and the sounds it tagged, such as laughter or applause), the last moments found
  (`moments`), a search waiting for its speech (`wanted`) and the last search's failure (`momentsError`). Lists never
  carry the transcript; a clip's editor loads the words around its moment (`GET /api/media/:id?from=&to=`).
- **Finding clips** (`POST /api/highlights/sources/:id/find`: how many, short/medium/long, an optional focus). With
  the speech known, the text model reads the transcript numbered by sentence, with the sounds heard after each
  (`[laughter]`, `[applause]`), in parts of 24,000 characters (up to 8, in parallel), as data; it picks
  non-overlapping sentence ranges of the asked length and rates each 1–10 for hook, payoff, clarity and energy.
  `acceptMoments` checks them (sentence edges with a little air, the accepted lengths, no overlap) and `viralityScore`
  weighs the parts into the **virality score** (10–99), plus 3 for each time people laughed, applauded or cheered in
  the moment or the 2 s after it (`reactionsIn`, 9 at most). It is shown as an estimate, never a promise of views. The
  best scored are kept. Twenty successful searches per person and day; a failed one gives its search back. A video
  whose speech is not known yet is transcribed first: free up to 10 minutes (the daily allowance), else as a run of
  kind `speech` for `speechCredits` (1 per started 30 minutes, the price the person was shown; refunded if it fails).
  The search waits in `meta.wanted` and runs in the workflow right after the transcription (`momentsAfterSpeech`).
- **A clip** is a video of format `highlight` (created with `POST /api/videos`): its source and moment (5 s to
  3 minutes), instant cuts (`shared/cuts.ts`: pauses over 0.6 s shortened, fillers removed, on the 1/30 s grid),
  a layout, captions (style and position), an optional hook title (`headline`), music, the post text, and the
  writer's note on the moment (`moment`: score and reason, never rendered). It costs 1 credit per started minute of its
  moment; an edit is free unless less than half of its new moment lies in the moment last paid for (`specCredits` with
  the stored spec). That moment is the server-owned `paid`, recorded when the run that charged for it made the clip (a
  clip saved before it was kept starts from its stored moment), so a chain of edits costs what one jump does, and a
  refunded run's moment is charged again; a clip whose first run failed (refunded) costs a new one when it is made again.
- **Layouts**: `follow` (a 9:16 crop on whoever is talking, `shared/track.ts`), `split` with two windows stacked
  (`speakers`: placed on the two people found unless the owner moved them; `screen`: a camera window over the screen),
  `crop` (one window) and `fit` (the whole picture over a blur). A window is a centre and a zoom; `paneWindow` turns it
  into the exact rectangle of the pane's shape inside the picture, the same in the preview and the render plan.
- **The run**: when the layout needs it (`follow`, or `split` placed automatically) and the moment was not measured
  yet, the renderer's `track` operation finds the faces in the moment (YuNet, 4 samples a second) and returns the crop
  path and the two people seen most (`faces`), kept as the server-owned `tracked` with the moment's key; a failure
  only leaves the picture centred. **Active speaker**: the Worker sends who talks when in the moment, phrase by phrase
  (`speechSpans`: the words joined into stretches split at pauses over 0.3 s, each with the diarized speaker nearest
  it within a second, else -1), so the pauses between phrases are known too. For every face the renderer compares its
  mouth with the last sample (a small patch between the mouth's corners, less the change of one on the nose, so a
  moving head is not talking). A face whose lips move no more (×1.3) while someone talks than in the pauses — a photo,
  a face on a slide or a changing screen — is never the speaker. Each turn of at least a second goes to the face
  clearly moving its lips most, and a speaker label keeps the face it was matched to most often (so a turn whose lips
  were not readable still finds its face); when no turn is clear by itself (one voice the whole moment), the shot
  holds on the face whose lips move most with the voice rather than the biggest. The crop cuts at each change of
  speaker (never more than once a second) and follows that face calmly within the turn; with no speech, or one face,
  it follows the face seen most. `trackKey` carries the tracker's version (`TRACKER`), so a better tracker measures
  clips again when they are made again. A render that fails logs `Render failed` with the run, the code and FFmpeg's
  last error line (`detail`), which never reaches the owner. Then `planHighlight` makes one
  video segment: the moment trimmed, its kept parts, and either the `follow` path, `fit: "contain"` or `panes`; the
  clip's own sound; captions from the transcript's words cut like the picture; the hook title; music under it all.
  Nothing in a clip is AI-made, so it is never marked as such.
- **Posting**: clips post like any video; the Clips page can schedule a batch one a day (or twice a day, weekly) on
  chosen channels.

## Series autopilot

A series (`server/series.ts`, settings in `shared/series.ts`) is a template, its settings and a `next_slot`. Its
schedule (`shared/schedule.ts`) is 1–6 times a day on chosen weekdays in an IANA time zone; `slots()` lists them,
handling daylight saving time. Plans limit how many series a person has; text to video cannot run as a series.

- **Planning.** A new series points at the first slot at least 10 minutes away; by default its first episode is
  started at once, so the owner sees what it makes before anything posts. Changing the schedule or resuming a paused
  series starts again from the first slot at least 10 minutes away that has no episode (`planFromNow`): episodes
  already made for coming slots are kept, so no slot is written, charged or posted twice. One whose time the schedule
  still has stays there; one whose time it dropped (18:00 became 19:00) moves, with the posts scheduled at its old
  time, to the first coming slot without an episode. Pausing cancels what was still scheduled, with the reason
  `PAUSED`; resuming schedules those posts again (`resumePosts`): at their slot, or at once when it passed less than
  3 hours ago (an older one is left for the owner to post by hand). Deleting a series keeps its videos.
- **One main character** (`server/characters.ts`, `series.character_asset` and `character_key`). A video draws its
  recurring characters on a reference sheet first and every scene from that sheet, which keeps them the same within
  the video; a sheet drawn anew for each episode would be the same words with another face. So the sheet of the first
  episode that draws the series' character (the `subject` of its settings) is copied to a file of the series' own
  (`media_assets` with no video, `meta.series`), and `makeSheets` gives every later episode that file instead of
  drawing one. The sheet is found by its key, the fingerprint of the description and the art style
  (`characterSheetKey`): after either changes the next episode draws a new sheet, which replaces the old one; an
  episode whose own character was edited keeps its own sheet. `DELETE /api/series/:id/character` ("New look") forgets
  the drawing (refused while an episode of the series is being made); deleting the series deletes it (a trigger).
  The copy is never needed to make an episode: when it cannot be kept (storage full, the migration not applied yet)
  the episode is drawn from its own sheet as before.
- **Made ahead.** Every minute (when `MEDIA_ENABLED=true`) `dispatchSeries` takes active series whose next slot is
  within `MAKE_AHEAD` (6 hours on autopilot, 24 hours in review mode), at most 10 a minute. Each is **claimed** for
  15 minutes (`attempted_at`) and handed to the workflow as an `episode` job.
- **Attempt.** The workflow's `episode` step (`runEpisode`) reuses the video already made for that slot, or writes
  the episode (avoiding the series' 40 latest titles, picking a library track of its mood, sound effects when the
  series has them on and, for storytime, a background clip), builds the spec and creates the video with the idempotency key `episode:<series>:<slot>`. Autopilot
  episodes are approved when they are made; review-mode episodes wait. The series then moves on to the slot after.
  A new series starts in review mode (`defaultSeriesSettings`): the owner sees an episode before it is posted, and
  switches to autopilot when the episodes come out as they want. Stored series and the API keep their setting.
- **Retries and blocked reasons.** A slot that cannot be made is skipped with a reason kept in `series.blocked`:
  `trial` (the free trial ended), `credits` (not enough credits), `storage` (the storage is full; checked before the
  episode is written), `busy` (20 runs active) or `failed` (the writer failed). A writer failure is retried by the cron
  after the 15-minute claim, up to three attempts, before the slot is skipped. The owner gets one e-mail when a series
  becomes blocked by credits, storage or the trial (not for every skipped slot), when the series sends notices.
- **Late grace.** A slot more than 3 hours (`LATE_GRACE`) in the past is never made late: the series jumps to its next
  slot. An episode that becomes ready after its slot still posts at once if the slot passed less than 3 hours ago;
  later ones are left for the owner to post by hand.
- **Notices.** `videoReady` e-mails once per video (`notified_at`): when it posts, or that it waits for review.
  `videoFailed` e-mails once when an episode could not be made.
- **"Make one now"** (`POST /api/series/:id/episodes`) makes an extra episode, or the one of a coming slot. The
  browser sends an `idempotencyKey`, kept until the request succeeds; an extra episode's run uses
  `episode:<series>:extra:<key>` (a slot's `episode:<series>:<slot>`), so a retry after a timeout gets the episode
  already made instead of writing and charging a second one.

## Publishing

`POST /api/videos/:id/publish` posts a ready video to chosen accounts now (in a minute) or at a time up to 180 days
ahead, publicly or privately (TikTok and YouTube; Instagram cannot); it approves a video still waiting for review. A
series' approved episode is scheduled on the series' accounts at its slot (`scheduleEpisode`), once per account: an
account that already had a post of it, canceled or failed included (a timed-out post may be live), is skipped, so
making the episode again after an edit never brings a post back. Posts canceled by pausing the series are the
exception: resuming schedules them again. Each network's limits
(`shared/social.ts`) are checked first: TikTok 3 s–10 min, YouTube Shorts up to 3 min, Instagram Reels 3 s–15 min.

Every minute `dispatchDue` (`server/publishing.ts`):

1. fails publications stuck in `publishing` for 2 hours (`TIMEOUT`);
2. fails due publications whose video failed, or is still being made 6 hours after its time;
3. claims up to 25 due publications of ready videos: status `publishing`, a fresh media-link token, `attempts + 1`;
4. starts a **Publication** workflow named `pub-<publication>-<attempt>` for each.

The workflow (`server/publish-workflow.ts`) checks the video and account, refreshes the token when needed, then
**starts the post once**: the network client saves a checkpoint in `publications.ticket` before any call that makes a
post public, so a replayed step resumes by polling instead of posting twice. Refusals that may pass (rate limits,
outages) are started again after 1, 5 and 15 minutes; then it polls every 15 seconds for up to 30 minutes and records
the URL. A run that cannot tell whether the post went out fails with a message asking the person to check their
profile before retrying. Failures are stored as plain-English messages; an `AUTH_EXPIRED` marks the account expired.

**Notices** (`server/notices.ts`): an autopilot must not fail in silence. When a post fails for good its owner is
e-mailed once with the reason and a link to post it again (an episode's only when its series sends notices); when a
channel turns expired (a refused token, an ended connection, the weekly channel check) its owner is e-mailed once to
reconnect it, with the running series that post to it.

- **TikTok**: Content Posting API, the file uploaded in chunks from R2 (`FILE_UPLOAD`). By default as a draft to the
  person's TikTok inbox (`/post/publish/inbox/video/init/`): done once TikTok reports `SEND_TO_USER_INBOX`, recorded
  as published with `draft=1`, no link and no stats; the video's page offers its caption to copy and reminds them to
  turn on TikTok's AI label. With `TIKTOK_DIRECT_POST=true`, direct post with the caption and `is_aigc` set for AI-made
  videos.
- **YouTube**: a resumable upload from R2 with `#Shorts` in the description and `containsSyntheticMedia` for AI-made
  videos.
- **Instagram**: a `REELS` container whose `video_url` is the capability link
  `/api/publish-media/:publication/0.mp4?token=` (valid while that publication is publishing, 24 hours at most), then
  `media_publish`.

OAuth tokens are sealed with AES-256-GCM (`TOKEN_ENCRYPTION_KEY`, `server/crypto.ts`) and never leave the server.
Instagram's 60-day tokens are renewed in their last 10 days by the 03:17 UTC maintenance.

**Video stats** (`server/metrics.ts`): at minute 2, 7, 12, … of every hour the cron reads views, likes, comments and
shares (saves on Instagram) of up to 40 posts on up to 10 accounts, for posts published in the last 30 days: first 30
minutes after posting, every 3 hours for two days, then daily. A number a network does not report stays empty.

## Billing

**Usage windows** (`allowance` in `server/billing.ts`). Credits are spent from one window at a time:

- each paid month of a subscription has its own window, `user:subscription:period_start`; a yearly period is cut into
  calendar months from its start (`:1` … `:11`), each with the plan's monthly credits;
- the free trial is one lasting window (`user:trial`) with 4 credits, once per mailbox: an HMAC of the mailbox (Gmail
  dots and `+tags` ignored, keyed with `TRIAL_HASH_SECRET`) in `trial_history` survives account deletion (it is written
  in the same transaction as the window, so accounts of one mailbox opened at once can't both start fresh); new videos
  can be made for 7 days after sign-up;
- a renewing subscription keeps its last paid period for 3 days while Stripe collects the invoice;
- an upgrade inside a month adds only the unused share of the difference; a downgrade uses the new plan's credits;
- **rollover**: a new paid month starts with the credits left in the previous paid month (a month of the same
  subscription always; one of an earlier subscription only if it was created within 45 days), capped at three months of the plan's credits (`ROLLOVER_MONTHS`) plus the credit packs bought in it. When
  that month's period of the same subscription was replaced before the month ended (a change between monthly and
  yearly billing starts a new period at once, and Stripe pays back the unused time), the plan's credits of the unused
  share stay behind (counted from the new period's start); its credit packs never do. Free months (grants) and the
  free trial never pass on their own credits, but credit packs and call credits added in them move on (taken off the
  old window) to the next paid or free month;
- storage follows the plan (`media_limits`); files over a lower limit stay, new ones wait.

**Subscriptions**: Stripe Checkout in `subscription` mode for a paid plan and interval (`month` or `year`), from the
price IDs in `STRIPE_PRICE_*`. The checkout needs a confirmed email, `BILLING_ENABLED=true`, the operator details and
the person's express request for the plan to start at once (recorded in `checkout_consents` with its version and
repeated on Stripe's page). The price is checked before the session is created: active, USD, the exact amount of
`shared/plans.ts`, interval and count 1. A customer with a live subscription is sent to the Customer Portal's plan
change confirmation instead; one open checkout per person (`checkout_intents`). Optional Stripe Tax
(`STRIPE_AUTOMATIC_TAX=true`). After payment the contract is confirmed by e-mail (retried hourly for a week).

**Webhook** (`/api/billing/webhook`): the signature is verified, each event is handled once (`billing_events`), and the
subscription is always read back from Stripe rather than trusted from the payload; an older reading never overwrites a
newer one. A nightly reconciliation (03:17 UTC) re-reads customers whose plan looks doubtful.

**Credit packs**: one-time Checkout payments (`mode: payment`) with inline `price_data` (`shared/plans.ts`
`creditPacks`), only for people on a paid plan. Credits are added by the webhook (`checkout.session.completed` or
`checkout.session.async_payment_succeeded`), never on the redirect, once per Checkout session, to the current window's
`quota` and `topped`.

**Refunds and disputes**: a refunded credit pack (its payment intent is in `credit_topups`) takes back its unused
credits once, however often Stripe sends the event: from its window, and from the credits carried into the current
window if they rolled over. A fully refunded subscription payment (Stripe's invoice payments place the charge's payment
intent on a subscription invoice; a Charge has no `invoice` field in this API version), a dispute, a withdrawal or the
deletion of the account ends paid access (`endPaidAccess`): Stripe subscriptions are cancelled and the paid windows'
quota is set to what was used. A full refund of any other charge only logs `Refunded charge is neither a credit pack
nor a subscription payment; check it by hand`.

**Withdrawals** (`server/withdrawals.ts`): within 14 days of subscribing an administrator ends the plan and refunds
`floor(paid × (quota − used) / quota)`, where `quota` is the paid period's credits (twelve months' worth for a yearly
plan) and `used` the credits used in all the subscription's months (`shared/withdrawal.ts`): after a change between
monthly and yearly billing `paid` counts the earlier period's invoice too, so its use counts as well.

**Plan grants** (`server/plan-grants.ts`): an administrator gives a paid plan for 30 days as a `subscriptions` row with a
`grant_` ID, so it gets its own window and ends by itself. It wins over a lower paid plan; reconciliation, refunds and
withdrawals never touch it. Its own credits don't roll over; credit packs bought and call credits given during it do.

## API keys, REST API and MCP

`server/api.ts`. A key is `hss_` plus 48 hex characters, shown once; only its SHA-256 and a 7-character prefix are
stored (`api_keys`). Up to 10 keys per person, a confirmed email is required, and `last_used_at` is written at most
once a minute. Requests send `Authorization: Bearer hss_…` and act as the key's owner with the same credits, limits and
checks as the app; making a video through the API is limited to 30 an hour.

- **REST** (`/api/v1`): `GET /me` (plan and credits), `GET /types` (video types, art styles, voices, languages),
  `GET /videos`, `POST /videos` (writes and makes a video), `GET /videos/:id`, `GET /series`,
  `POST /series/:id/pause|resume`.
- **Clips** (REST): `GET /sources`, `POST /sources` (import a video from a link, `{ url }`; 202 while it downloads),
  `GET /sources/:id` (moments with their index), `POST /sources/:id/find` (with `credits` to agree to transcribing a
  long video) and `POST /clips` (a moment by index, or `start`/`end`; layout, caption style, captions, hook title,
  pause removal).
- **MCP** (`/mcp`, Streamable HTTP, JSON-RPC 2.0, protocol `2025-06-18`): `POST` with one message or a batch of up to
  20; notifications get 202; `GET` and `DELETE` answer 405 (no server stream, no session). Tools: `list_video_types`,
  `create_video`, `get_video`, `list_videos`, `list_series`, `set_series_status`, `list_long_videos`, `import_video`,
  `find_clips`, `get_long_video`, `make_clip`, `get_account`. A tool's failure is returned as its result with
  `isError`, in plain words. 300 requests an hour per person.
- **Signed download links**: a ready video's `download` is
  `/api/v1/files/:video?exp=&sig=`, an HMAC-SHA256 (keyed with `TOKEN_ENCRYPTION_KEY`) of the video, its render and the
  expiry, valid for one hour, served as an attachment without a session.

## The assistant

A chat in which an agent makes videos with the app's own tools (`shared/agent.ts`, `server/agent.ts`,
`src/app/Agent.tsx`, `/app/assistant`). Everyone's (`AGENT_OPEN` in `shared/agent.ts`); every message is a paid call
to the model, so a free account has 15 a day and a paid one 200.

- **The loop** runs in the Worker. A turn asks the model, runs the tools it calls and gives their results back, up to
  ten rounds, until it answers in words. The model is Claude Sonnet 5.5 (`AGENT_MODEL`, default
  `anthropic/claude-sonnet-5.5`) through the Workers AI binding, in Anthropic's Messages shape, at effort
  `AGENT_EFFORT` (`low`). The model is asked for a stream (`stream: true`: Anthropic's
  server-sent events, read by `readStream`) so its words reach the chat as it writes them; a stream that can't be
  read is taken back and the answer asked for whole, and then answers are asked for whole for ten minutes so no round
  is paid for twice (`AGENT_STREAM=off` asks for them whole always). A turn is answered as it happens, as server-sent
  events (`TurnEvent`: the words as they are written and then whole, a tool's start and end, a card, an action, an
  error), the last one the chat as it stands, with a comment line every ten
  seconds so a long step is never a silent connection. The screen shows them as they come; a chat opened while a turn
  runs elsewhere (`busy`) is read again until it has ended. One turn at a time per chat
  (`busy_until`); 40 turns an hour per person, and 200 a day on a paid plan, 15 on the free one.
- **Tools**: those of the API and MCP server under the same names (`callTool` in `server/api.ts`: video types,
  videos, series, long videos, clips, the account), and the assistant's own: `list_voices`, `search_library`,
  `list_my_files`, `list_presenters`, `show_media`, `suggest_replies` (a question with answers to tap; it ends the turn), `write_draft`,
  `get_draft`, `edit_draft`, `make_video`, `animate_video`, `prepare_video`, `plan_graphics`, `list_channels`,
  `publish_video`, `list_posts`, `load_skill`. Its instructions have it ask for a video's length before the
  first draft (a second costs credits), once, with answers to tap. A draft is the
  writer's (`draftVideo`, with Create's limits), kept in `agent_drafts`; it opens in the editor
  (`/app/create?template=…&agentDraft=…`) and is made once, however often that is asked (`video_id`).
  **Presenters**: `list_presenters` gives the avatars offered and what one costs (none: the site offers none, and it
  says so); `show_media` shows them as pictures; `write_draft` takes `presenter` (an avatar's id), `presenter_quality`
  and `presenter_layout`, and type `avatar` for a video with the presenter on camera the whole time; `edit_draft`
  adds, changes or removes a draft's presenter. The draft's price includes the presenter, and its card names them.
- **Questions**: `suggest_replies` takes the `question` itself (required) and its options. The question is put into
  the message as its words (unless the model wrote the same words already), so the owner always reads what is asked
  and why, even when the model wrote nothing else; buttons without a question are refused and the model asks again.
  The chat shows the options as buttons with **Something else…** after them, which takes the owner to the box to
  write their own answer. The instructions have it say what it found after tools that looked or planned, ask one
  thing at a time, and never join two questions' answers in one option.
- **What it shows**: a tool's result can carry cards (`Card`): the graphics planned for a video (`plan_graphics`: the
  style and what each graphic shows), media to look at or play (a picture, a clip, music, a
  sound, a voice: only what the owner is offered, checked on the server), a draft with its scenes and cost, a video
  that updates itself while it is made.
- **Spending** (`SPENDS`: `make_video`, `make_clip`, `animate_video`, `find_clips` with credits): the call is priced before it runs and
  is not run. The turn stops, the chat shows the action with its cost, and `POST …/actions` with `confirm` runs it
  as the app's own screens would (the same checks and limits) and lets the model go on; `decline`, or saying
  something else instead, answers the call as not done. A call that can't be priced is never run.
- **Moving scenes**: a scene's AI picture can be an AI clip made from it (`animatedSpec` in `shared/formats.ts`, as
  the editor's "AI clips for all picture scenes": each clip 5 or 10 seconds by its scene's length). In a draft,
  `edit_draft` takes `animate_all`, `animate_scenes`, `still_scenes` and `clip_quality`, and the draft's price
  includes the clips. In a made video, `animate_video` is one of the calls that wait: the edit is priced with
  `specCredits` against the stored video, shown, and on confirm saved as the editor saves an edit (`saveVideoEdit`
  in `server/videos.ts`), which makes the video again.
- **Posting** (`publish_video`) waits for the owner in the same way, though it costs nothing: a post can't be taken
  back. The call is checked as the Publish screen checks it (`planPublish` in `server/publishing.ts`: the video is
  ready, the channels are the owner's and work, YouTube's made-for-kids answer is there, the time is allowed) and
  the chat shows the channels and the time; confirmed, `publishVideo` schedules it. The times the owner names are
  read in their time zone: the browser sends it with every message (`zone`), and the model is told the owner's
  local time. Channels are connected on the Channels page only (`list_channels` reads them).
- **Skills** (`agent_skills`): a name, a line saying when it fits, and instructions. The site's (no owner,
  administrators write them) and each person's own, up to 20. The model's instructions list the names and the lines;
  a skill's text reaches it only through `load_skill`.
- **What is stored** (`agent_messages`): the messages in order as the model's API has them (words, tool calls, tool
  results) with what the chat shows. The model's thinking is kept only while a turn runs and never stored, so a
  stored chat never carries a thinking block made under other instructions (a deploy, a changed skill); a request
  the provider refuses is asked once more without the turn's thinking. Calls left open by a lost connection are
  answered as interrupted when the owner next writes. The model reads the latest 80 messages, from a whole turn on.

## Explainer graphics on a clip

What an editor adds by hand to a talking video, planned from its transcript (`shared/graphics.ts`,
`server/graphics.ts`, a clip's `graphics`): a **title card** over the hook, a **step label** while a numbered point
runs, a **list** that builds up as its items are named (beside the speaker, or full-screen), a **key term** shown
large. One brand colour for all of them.

- **Planned** by the writer model from the words of the clip's moment, each word with its number
  (`numberedTranscript`): the model answers with word numbers, `acceptGraphics` turns them into moments on the
  source's clock and keeps only what fits (words that exist, lists of two to four things, lists and terms one after
  another, never over each other). Free, 40 an hour (`POST /api/highlights/sources/:id/graphics`). The video's
  speech must be known.
- **Stored** on the source's clock, like the moment itself, so trimming the clip or cutting its pauses keeps every
  graphic at its words (`snapCutTime`: one that begins in a pause that was cut comes in where the clip goes on).
- **Drawn** with the captions' own items (`graphicScenes` → boxes, text and keyframes of `shared/caption-scene.ts`):
  the browser preview and the render show the same thing, under the captions. A full-screen graphic washes the
  footage in a dark shade of the colour. No new renderer operation.
- **Styles** (`graphicStyles`, `themeOf` in `shared/graphics.ts`): the same layout drawn four ways. **Modern**:
  rounded cards in the owner's colour, capitals. **Classic**: serif italics, thin gold rules and Roman numerals on
  dark brown (history, culture). **Bold**: black panels, the punch words dark on a yellow block (news, sport).
  **Minimal**: plain white type on the footage, no panels. The planner suggests the one that suits the talk's subject
  (`style` of its answer); the owner sees it marked "Suggested" and can choose another. A clip saved before styles is
  Modern.
- **Where they sit** (`position`): the graphics beside the speaker go in the **lower third** by default, ending just
  above the captions, because a card at the top covers the face of someone framed closely; `top` puts them under the
  step label. Full-screen graphics and the step label are not moved.
- **The plan is kept** with the video (`meta.planned`: the moment, the plan, when): the same moment asked again
  within a day is answered without the model, so what the owner was shown (on the Clips page, by the assistant's
  `plan_graphics`) is what the clip gets. "Plan again" (`again: true`) asks the model anew.
- **Icons**: a title card, a list (its heading and each item) and a key term can carry an icon of the **icon
  library** (`shared/icons.ts`). An icon is path data of moves, lines and cubic curves on a 24-unit grid, drawn
  either as lines (`stroke`) or as filled shapes (`fill`), always in one colour (the style's). The browser strokes
  or fills it as a canvas path; the renderer draws it as an ASS drawing (`iconDrawing` in `server/caption-ass.ts`):
  a line icon with every stroke traced there and back, so the shape has no inside and its border is the line; a
  solid icon with its contours as they are, filled.
  - **Built-in**: 464 line icons in eighteen categories (`shared/icon-data.ts`, generated), each with the words it
    is found by. They are Lucide's (ISC licence, the set the interface uses), read by `scripts/build-icons.mjs`. To
    add one: a line in the script's list, run it, and add the label's translation.
  - **The site's own** (`server/graphic-icons.ts`, table `graphic_icons`): collections of SVG files an
    administrator uploads in Admin → Icons. `shared/svg-icon.ts` reads a file into the same path data (the build
    script uses the same reader): only geometry is read (paths, lines, circles, ellipses, rectangles, polylines,
    polygons, with group transforms and `style` properties); colours, gradients, text, pictures, scripts and
    definitions are left out, so what is stored is numbers, never the file. A file that strokes is a line icon,
    anything else a solid one; the even-odd fill rule is turned into contour directions (the renderer fills by
    winding only); what is drawn is fitted to the grid. Up to 600 icons, each up to 12,000 characters of path data.
    Ids are `u-` and ten hex digits. `GET /api/graphics/icons` gives them to the signed-in app, which registers
    them in the library (`registerIcons`); the Worker does the same before planning and before a clip with graphics
    renders (`knownIcons`: read again after a minute, or at once for an icon it doesn't know). A hidden icon is not
    offered but still drawn where it is used; a deleted one draws nothing. Without the table (migration not applied
    yet) there are only the built-in icons.
  - The planner is given the library (ids and what each shows, the site's own included) and may choose from it or
    leave an icon out; an id the library doesn't have is dropped, and a list has icons on every item or on none.
    The editor's picker shows the site's collections first, then the built-in categories, and searches in the
    site's language and in English.
- **Made** with a clip on request: the Clips page's **Explainer graphics** option, the editor's **Graphics** section
  (plan again, change the colour and every text, full-screen or not, remove one), `make_clip` with `graphics: true`
  (the API, the MCP server, the assistant). A title card takes the plain hook title's place.
- **The whole video**: a video of up to three minutes that was listened to is offered as one clip (the first
  "moment" on its Clips page; `make_clip` with `whole: true`): edited as it is, not cut into moments.
- **In the assistant**: a video is attached to a message with the paperclip (the owner's upload; the model is told
  its name and id), `prepare_video` waits until it is checked and listened to (`listenTo`: free speech finding
  without a search for moments), `plan_graphics` answers with the suggested style and what the graphics would show,
  and the model then asks the owner the two things only they know: whether the video already has subtitles or a
  title on it (`captions: false`, `hookTitle: false`, or the clip would show them twice) and whether the style is
  right. Then `make_clip` waits for the owner's confirmation as always.

## Safety and privacy

- **Requests**: exact Origin check on every state change (except the signed webhook and the API key routes); HttpOnly
  session cookies of which only a SHA-256 is stored; PBKDF2-SHA256 passwords; Turnstile on sign-up and the contact
  form (and on sign-in after repeated failures); rate limits per person or address.
- **Untrusted text**: prompts, scripts and model answers are data. Model output is cleaned and schema-validated.
- **Providers**: provider calls refuse redirects; outputs are downloaded only from known provider hosts; provider
  messages are never logged or shown. Failures become short codes with plain-English messages.
- **AI marking**: AI-made videos carry machine-readable marks and set the networks' AI labels when posted.
- **Deletion**: deleting videos, files or accounts queues R2 cleanup; work in progress is protected by triggers.
  Deleting an account cancels its Stripe subscription first.

## Maintenance

The cron (`server/maintenance.ts`) runs every minute; a stage that throws never stops the others and is reported:

| When | Stages |
| --- | --- |
| Every minute | `publish` (`dispatchDue`); `series` (`dispatchSeries`, only with `MEDIA_ENABLED=true`); last, after the stages below, `examples` (previews of new style examples, `makePreviews`, only with `MEDIA_ENABLED=true`; may wait up to a minute for the renderer) |
| Minutes 0, 5, 10, … | `runs`: re-dispatch runs whose workflow never started, fail runs older than 3 hours, mark videos left "being made" without a run as failed |
| Minutes 2, 7, 12, … | `stats`: video stats from the networks |
| Minutes 4, 9, 14, … | `youtube-quota`: today's YouTube uploads against `YOUTUBE_UPLOADS_DAILY`, e-mailing `ADMIN_EMAILS` at 80% and when YouTube refused one for quota (`server/youtube-quota.ts`) |
| Minute 17 of every hour | `summary` first (the operator summary, `server/operations.ts`), then `cleanup` (R2 deletes, only under `media/`, `library/` and `examples/`), `uploads` (unfinished uploads after a day, stuck checks after an hour, failed uploads after a week), `reviews` (provider work a failed run may have left), `retention`, `contracts` (confirmation e-mails) |
| 03:17 UTC | also `stripe` (reconciliation) and `social-tokens` (Instagram renewals, ended connections marked expired) |

The operator summary is e-mailed to `ADMIN_EMAILS` when it changes (or every 6 hours) and shown in Admin → Operations;
see [OPERATIONS.md](OPERATIONS.md).

## Retention

`applyRetention` (`server/retention.ts`) runs hourly as one D1 batch of bounded statements: expired sessions, links,
rate limits and OAuth states; contact messages after 365 days; Stripe event IDs after 90 days; checkout intents 7 days
after they expired; run prompts, provider tickets, input-link tokens and voice timings 30 days after the run finished
(only the revision and the watermark flag stay); failed or cancelled publications' media-link tokens and tickets after
30 days; trial identifiers unused for 730 days; terms acceptances and checkout consents 5 years after the account was
deleted, abandoned consents after 30 days, withdrawals after 5 years; accounts never confirmed after 30 days (never
one with a Stripe customer; one with work in progress waits). Periods and reasons: [PRIVACY.md](PRIVACY.md).
