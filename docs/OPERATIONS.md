# Operations runbook

How to keep Hookstreak Shorts running after launch: what alerts you, where to look, what the failure codes mean, what to do
when a provider fails, and how to handle withdrawals and free plans. Setting up from scratch is in
[DEPLOYMENT.md](DEPLOYMENT.md); what is kept for how long is in [PRIVACY.md](PRIVACY.md).

## 1. Signals at a glance

| Signal | Where | What it means |
| --- | --- | --- |
| E-mail "Hookstreak Shorts: maintenance needs a look" | inboxes in `ADMIN_EMAILS` | The hourly maintenance found something overdue or failing (section 3) |
| E-mail "Hookstreak Shorts: YouTube uploads at 80% of today's limit" or "…YouTube refused uploads, daily limit reached" | inboxes in `ADMIN_EMAILS` | YouTube uploads are near or at the project's daily limit (section 3, "YouTube upload limit") |
| Admin → **Operations** | the app (`/app/admin?tab=operations`) | Failures of the last 24 hours by area and code, work still open, accounts to reconnect, cleanup, Stripe, manual checks, the last maintenance run. Same data: `GET /api/admin/operations` |
| Admin → **Overview** | the app | Users, paying customers (free plans counted apart), videos, active series, runs and publications of the last 24 hours, and which features are configured |
| `GET /api/health` | an external uptime monitor | `200 {"ok":true}` when the Worker runs and D1 answers, `503 {"ok":false}` otherwise. Uncached |
| Workers Logs | Cloudflare → Workers & Pages → `faceless` → Logs | Every log line quoted in this file |
| Workflows | Cloudflare → Workflows → `faceless-content`, `faceless-publish` | One instance per run (its run ID), episode (`episode-<series>-<slot>…`), upload check (`inspect-<file>`), "Find speech" (`speech-<file>-<time>`) or publication attempt (`pub-<publication>-<attempt>`) |

Point an external uptime check (every 1–5 minutes, alert on anything but 200) at `${SITE_URL}/api/health`; it also
catches DNS, certificate and account problems nothing inside Cloudflare can report. If your plan offers alerts on
Workers Logs, alert on `Maintenance attention`, `Maintenance stage failed`, `Storage cleanup refused` and
`Request failed`; the admin e-mail covers the first three without it.

## 2. The admin console

Sign in with a confirmed address listed in `ADMIN_EMAILS`; **Admin** appears in the sidebar (`/app/admin`). Everything
under `/api/admin` answers 404 to anyone else.

- **Overview**: counts (users and new users, paying customers, free plans, videos made and published in 24 hours,
  active series, active and failed runs, failed publications) and the configuration: rendering (`MEDIA_ENABLED`), fal,
  ElevenLabs, HeyGen, Stripe, billing, token encryption, TikTok, Instagram, YouTube.
- **Operations**: the last hourly maintenance and its failed stages (a warning when none finished in 2 hours); tiles
  for runs open over an hour, publications publishing over an hour, scheduled posts overdue by 15 minutes and cleanup
  of R2 files waiting over a day (HeyGen copies waiting for deletion are counted apart, under it); failures of the last 24 hours (runs by service and code, publishing by network and message, stats
  reads by network, transcriptions); accounts to reconnect by network; Stripe (the nightly reconciliation, renewals
  overdue, the last webhook event, free plans running); work set aside for a manual check (section 5).
- **Billing**: *Withdrawal within 14 days* (section 6) and *Give a plan for free* (section 7).
- **Growth**: the **affiliates** (visits, sign-ups and paying customers, balances on hold, available and paid, and
  whether each still earns) and the **calls for credits**. Once a month, send each available balance of $50 or more
  by PayPal to the affiliate's payout address, then **Record payout** (optionally with the PayPal transaction ID): it
  marks those commissions paid. Refunds after a payout show as negative "refund taken back" rows deducted next time.
  Pause an affiliate who breaks the terms (spam, ads on our name, earnings promises, self-referrals): their customers'
  new payments earn nothing. **Commissions** shows each commission with its customer. For calls: after each one, click
  **Done** and write what you learned (what they make, what got in their way, what they'd pay for); it adds 30 credits
  and emails them. **Missed** lets them book again. A customer whose trial ended can't be credited: give them a free
  month first. `Affiliate commission not recorded; check it by hand` in the logs means a Stripe event's commission
  failed (billing went on).
- **Voices**: the narration voices people choose, each with a sample they play first. Add voices from the ElevenLabs
  account (with ElevenLabs' details and sample), then rename, describe, order, hide or make one the default. **Make a
  sample** (the waveform button) has ElevenLabs speak a text of yours, or the standard one ("Hi, I'm George…", about
  ten seconds of a story), with the same model as the videos, in place of the sample the voice had; **Make the missing
  samples** does it for every voice without one. ElevenLabs bills a character per character (about 160 a sample).
  Customers' **cloned voices** (with `VOICE_CLONES` set) are not in this list and can't be imported: they are theirs
  alone, and show in your ElevenLabs account named `hookstreak-shorts <first 8 of the user ID> <their name for it>`.
  Never delete one there by hand while its owner still has it (their videos stop being narrated); one whose owner
  deleted it or their account is deleted there automatically, at once or within the hour. The log line `Cloned voice
  could not be deleted for a week; delete it in ElevenLabs` names a voice to remove by hand (then delete its row from
  `voice_removals`); `Voice cloning is full` means `VOICE_CLONES` or the account's voice slots are used up.
  The **ElevenLabs account** cards at the top of this tab show the plan, the share of the period's credits used (red
  from 80%: narration fails with `VOICE_UNAVAILABLE` once they run out, so top up or upgrade before then), the voice
  slots, and how many more voices customers can clone. They need the API key's **User: read** permission.
- **Drama series**: creating a series on a story style, everyone has a **Drama** switch: a premise, a
  number of episodes and a cast of up to three, each with a look and a voice. Every episode continues the story from
  the ones before (the series page lists them under **Story so far**) and ends on a cliffhanger; cast members speak in
  their own voices over the pictures. With **Lip-sync** on, every scene a character says becomes a clip of its
  picture with the lips moving to the line (fal's MiniMax H3 Max Lip Sync, about $0.08 a second, charged 2 credits per
  5 seconds of those scenes). With **Film** on instead, the episode is written as short shots with no narrator, in
  scenes that each stay in one room (every shot there is drawn from one master picture of the room), and every shot
  is a clip. **Voices in the film** chooses who speaks. *The cast's own voices, lip-synced* (the default): the
  dialogue is recorded in exactly the chosen voices; a shot that shows the speaker is lip-synced to the line and any
  other is a silent cutaway under it (both about $0.08 a second at fal; a lip-synced shot is billed for at least 5
  seconds). Changing a line records the dialogue again and syncs every speaking shot again, which the editor prices
  before saving. *Spoken by the video model*:
  every shot is a clip in which the character plays the moment and says the line (fal's MiniMax H3 Max
  `reference-to-video`, about $0.08 a second of clip: roughly $3 for a 30-second episode, charged 2 credits per shot
  on top of the episode). Each clip is listened to with ElevenLabs Scribe; one in which the line was not heard is
  made once more (`Line not heard in a shot, making it again` in the logs), which fal bills and the owner is not
  charged for. The voices come from a short ElevenLabs sample of each cast member's voice, so they are like the
  chosen voices, not identical to them. Any shot can be made again from the episode's editor (**New take**, 2
  credits; free the first time for up to three shots of an episode). A shot the content filter refuses fails the episode (refunded); making it again continues from the
  shots already made, so change that shot's words or picture first. After the last episode the series pauses and
  says so; raise the number of episodes and resume to go on. Rejecting or deleting an episode takes it out of the
  story the next one is written from. Episodes cost what any episode of that length does; a dialogue is a few short
  ElevenLabs calls, one per speaker's stretch, where a narrated episode is one.
- **Product ads**: everyone has the **Product ad** style in Create (and it shows on the public pages). Add one
  to four photos of a product, say what it is, choose 15, 20 or 30 seconds: every shot is drawn and filmed with the
  photos (MiniMax H3 Max, about $0.08 a second), under a recorded voiceover, subtitles and music. A 15-second ad is
  7 credits and costs about $1.20 in clips plus three pictures and the voice. To take a style back to
  administrators only, mark its template `test: true` in `shared/templates.ts` (it then leaves the public pages).
  **Product page**: pasting the link of a product's shop page fills the form with its photos, name, description and
  price (also in the Assistant: "make an ad for this link"). It reads what shops publish for search engines; pages
  that draw themselves in the browser or block automatic visitors (large marketplaces often do) answer "This page
  couldn't be opened" or "We couldn't find a product", and the owner uploads the photos instead.
  Everyone's ads are filmed with one model, the site's: MiniMax H3 Max unless `AD_MODEL` names another (`heygen`,
  `seedance`, `seedance-25`; no deploy needed). Only administrators see the form's **Video model**, to compare the
  four (HeyGen's only on a site with `HEYGEN_API_KEY`): MiniMax H3 Max shot by shot (above); HeyGen Video 1 shot by shot, from
  each shot's picture without the photos (4 credits for 15 seconds; needs `HEYGEN_API_KEY`); and Seedance in one shot (one
  request films the whole ad, after the voice): Seedance 2.0 Fast, at most 15 seconds (19 credits, about $3.60 to
  run), and Seedance 2.5, up to 30 seconds (37 credits for 15 seconds, about $7 to run). When a
  provider refuses a request, Workers Logs show `Provider refused` with the fields it named: a wrong parameter of a
  model shows there.
- **The assistant**: everyone has **Assistant** in the menu: a chat that drafts videos, shows media to
  play and makes videos, asking before it spends credits. **Skills** there are instructions it follows when a request
  fits: yours for everyone ("For everyone on the site"), and each person's own. Every message is a paid call to
  Claude Sonnet 5.5 through Workers AI, paid by the site, not in credits (`AGENT_MODEL` switches the model,
  `AGENT_EFFORT` is `low`, `medium` or `high`): each person has 40 messages an hour, and in a day 200 on a paid plan
  and 15 on the free one (`AGENT_HOURLY`, `AGENT_DAILY`, `AGENT_DAILY_FREE` in `shared/agent.ts`). To take it back
  to administrators only, set `AGENT_OPEN` to `false` there. Its replies are streamed as they are written; `AGENT_STREAM` set to `off`
  sends them whole, and `Agent stream unreadable` in the logs means the stream could not be read and replies are sent
  whole for a while. The logs say `Agent model failed` (an error, or with `timeout: true` no answer in two minutes),
  `Agent model gave no answer`, `Agent tool failed` with the tool's name, and `Agent turn failed`, never with the
  conversation. "The assistant isn't set up on this site yet" means `migrations/0017_agent.sql` is not applied.
  It also **brings scenes to life**: asked for video instead of still pictures, it turns a draft's or a made video's
  pictures into AI clips (1 credit per 5 seconds, 2 in high quality), after showing the cost.
  It also **posts**: asked to post a made video, it shows the channels and the time and waits for the owner to
  confirm, then schedules the post as the Publish screen does (channels are connected on the Channels page only).
- **A free redo**: in a made video, making one scene's picture or clip again without changing the scene is free the
  first time (a garbled face, a bad take), for up to three scenes of a video; the second redo of the same scene, and
  a fourth scene's, cost as usual. Product ads are left out (their shots use the expensive film models). The site
  pays the provider for a free redo: a picture is a few cents, a film shot about $0.40, so at most about $1.30 a
  video. `FREE_REDO_SCENES` in `shared/formats.ts` changes the three.
- **Editing a customer's own video**: on **Clips**, a video of up to three minutes that was listened to can be made
  into one clip whole ("The whole video"), and any clip can get **Explainer graphics**: a title card, labels on
  numbered points, lists that build up and key terms, planned from what is said (the writer model, free) and shown
  where it is said, in a colour the customer picks. Every graphic can be changed in the clip's editor. In the
  **Assistant** a video is attached with the paperclip and edited by asking; the clip still costs 1 credit per
  started minute and is confirmed first. They come in four **styles** (Modern, Classic, Bold, Minimal): the AI
  suggests the one that suits the talk (Classic for history, for instance) and the customer can choose another, on
  the Clips page before the clip is made or in its editor after. Cards beside the speaker sit in the lower third so
  they don't cover a face; the editor can move them to the top. A video that **already has subtitles** would get a
  second set: the Clips page says to switch Captions off for it, and the assistant asks before it makes the clip
  (nothing detects burned-in subtitles automatically). The graphics can carry icons from the **icon library**: 464
  built-in line icons (money, work, home, people, health, food, travel, transport, tech, learning, science, history,
  law, arts, sport, nature, time, signs) and **your own collections** (Admin → Icons, below). The AI picks one where
  it fits, and the customer changes it in the clip's editor (a searchable picker). The graphics are templates drawn
  by the renderer, not hand-made motion design: icons are one colour, there are no multi-colour illustrations, and
  customers can't upload their own graphics. More built-in icons are added with `node scripts/build-icons.mjs` (see
  its first lines).
- **Translate**: a made video's page has **Translate**: choose up to five languages, read each translation and its
  price (translating is free, 30 an hour), then make them. Each is a new video with the same pictures and the words
  said again by the same voice, for the price of the voice alone (1 credit per started 30 seconds); the site pays
  the provider for the voice only. Not for films with acted shots, videos with a presenter, one-shot ads, clips of
  long videos or videos narrated by the owner's own recording. The quality of a translation is the writer model's:
  `Text model fell back` in the logs means the usual text model translated instead.
- **Credit history**: Billing lists every credit spent, given back or added (videos, edits, free redos, failed videos
  with their credits back, packs, each month's credits and what rolled over). It reads the existing tables, so there
  is nothing to migrate. A deleted video's lines go with it; the page says how many credits of the month that was.
- **Other openings**: on scene 1 of a narrated video the editor offers **Try other openings**: three first lines from
  other angles (a fact, a question, a bold claim), written from the script alone by the writer model, free, 30 an
  hour per person. Choosing one changes the words like typing them would (a made video records the voice again).
- **New series start with review on**: an episode waits for the owner before it posts, and they switch review off
  when the episodes come out as they want. Series made before keep their setting.
- **Photos of people**: in the **Holiday greeting** style, everyone can add up to four photos of the
  people they greet and tick that they have their permission; the video's pictures then show those people, drawn in
  its art style. To take it back to administrators only: set `PEOPLE_PHOTOS_OPEN` to `false` in `shared/people.ts`.
  Watch for likeness and for pictures the model refuses (real faces, children).
- **Cinematic videos**: in Create, everyone has a **Cinematic** switch (not on Storytime): every scene becomes an AI
  clip with a camera move, scenes cut hard and the video gets a film look. People choose the clips' quality; the
  clips are made with everyone's model (`FAL_CLIP_MODEL`, Kling unless set: its clips are silent, so the video has
  the voice and the music; a model that makes sound, such as `minimax-h3` or `flux-3-max`, adds the clips' ambience
  quietly under the voice). Administrators also choose the model per video, from those listed in
  `FAL_CLIP_MODEL_ADMIN`, to compare them. It costs credits like any video with every scene animated (a 60-second
  one about 15 to 35, shown on the draft before anything is charged), and fal bills each clip: watch the clip spend
  after turning it on for everyone.
- **Icons**: your own icon collections for the explainer graphics. Type a collection's name (History, My brand),
  choose SVG files (one icon per file, up to 300 KB each) and **Add icons**. Each icon is named after its file:
  rename it to what it shows, because that name is what people search and what the AI reads when it chooses an icon.
  Line icons and solid icons both work; an icon is drawn in one colour (the graphics' style decides which), so
  colours, gradients, text and embedded pictures in a file are left out, and a multi-colour illustration becomes a
  single-colour silhouette. A file that can't be read is listed with the reason. Hide an icon to stop offering it
  (videos that have it keep it); delete it or its whole collection to remove it (a clip made again is then drawn
  without). Upload only icons whose licence allows use in a product people make videos with: your own drawings,
  open-source sets (Lucide, Tabler, Phosphor, Material Symbols), or a set bought with a licence that covers it
  (most marketplace licences do not cover "on-demand" tools). Needs `migrations/0018_graphic_icons.sql`: "The
  database isn't ready for own icons yet" means it is not applied (Actions → Migrate).
- **Presenters**: the AI presenters people can put on camera (with `HEYGEN_API_KEY` set). **Add from HeyGen** pages
  through HeyGen's stock avatars (filters: gender, HQ only, name or tag among the ones loaded): pick one, confirm your
  HeyGen plan lets you offer it, add it. **Add by ID** takes a look ID: of a HeyGen stock avatar you found in HeyGen,
  or (**My own avatar**) of an avatar of your HeyGen account;
  only add your own avatars of people who agreed to be offered here. Each shows the qualities HeyGen can animate it in (Regular:
  Avatar IV; High: Avatar V); the refresh button reads them again. Rename, order or hide them; one a video has can only
  be hidden. Every presenter video is billed to the HeyGen account's API credits (about $0.04 a second in regular
  quality, $0.12 in high), while people pay 1 or 3 credits per 5 seconds. Once at least one presenter is offered,
  Create shows the **Avatar video** type (a presenter on camera the whole video, saying a topic the AI writes up or
  the customer's own words), the editor shows **On-screen presenter** for other narrated videos, and the assistant
  offers presenters. With none offered, customers see none of the three; an administrator still sees the Avatar video
  type, with a note to add presenters.
- **Library**: the shared music, clips, pictures and sound effects people search and pick from. **Make a sound
  effect** has ElevenLabs make takes from a description or an idea, to listen to and **Save to library** (each take is
  billed by ElevenLabs; "isn't set up" means the key lacks the Sound Effects permission or credits). Sound effects made
  with videos (when a scene needed one the library lacked) **wait for review**: only the person whose video needed one
  is offered it. Filter **Waiting for review**, listen, **Approve for everyone** the good ones and switch off the others
  (`SOUND_AUTO_DAILY` sets how many are made a day; the logs say `Sound effect made for a video`). Upload (kind, file up
  to 50 MB, a 20 MB picture or a 10 MB sound effect of 0.2 to 30 seconds, name, genre for music or category for the
  others, description, tags with suggestions, the AI mark; **Fill in with AI** suggests the details from the chosen file before you upload) or **Add from my media** (your uploads and
  the AI pictures and clips made for your videos, with their name, prompt as the description and the AI mark; the
  details open right after to check). Preview, edit the name, genre or category, description, tags and AI mark (✨ on
  an item has AI fill them in: it looks at the picture or frames of the clip, or listens to a minute of the track, and
  judges only that, not what is filled in; it keeps your name and offers its own beside it ("Use it"); nothing is saved
  until you check and save), switch off or delete; the list shows what each item is used by. If AI
  can't describe a file, `Describe model failed` is logged; `DESCRIBE_MODEL` switches the model. People search by name, description and tag, so describe what an item shows
  or sounds like. Music is picked by its mood tags (`calm`, `upbeat`, `inspiring`, `dark`, `epic`, `mysterious`,
  `playful`, `ambient`), and people can also listen to the tracks and choose one themselves; clips loop behind storytime videos and, like pictures, can be any scene's picture. Videos that
  show an item marked as AI-made are disclosed as AI-made when they're posted. Switched-off or deleted items leave new
  videos; made videos keep their render.
- **Examples**: a real video for each faceless style, played on its card in Create, on the home page and on its tool
  page (the home page's hero shows real examples once three styles have one). Make a video in the style, then choose
  it from the style's list (videos of the style's own type come first); it is copied, so deleting the video later
  keeps the example. Replace or remove it at any time; a style without one shows its drawing. Choose videos up to
  100 MB that show the style at its best, and only ones that are yours to show. A minute or two after a choice the
  renderer makes the small preview the cards play (the first 8 seconds, about 1 MB); the card says "Making its
  preview…" until then. If it fails three times (`Example preview failed` in Workers Logs, with the renderer's reason)
  the cards play the full video; choose the video again to retry.
- **Messages**: the last 100 contact-form messages; abuse reports are red, billing and withdrawal requests amber. Each
  message is also e-mailed to `ADMIN_EMAILS`.

## 3. The hourly summary e-mail

The cron runs every minute (`server/maintenance.ts`); the hourly part runs at minute 17 and **starts** with the summary
(`server/operations.ts`), so a stage that later fails or runs out of time cannot hold it back. When any line is above
zero it logs `Maintenance attention` with the counts and e-mails up to 10 valid addresses in `ADMIN_EMAILS` through the
`EMAIL` binding, from `EMAIL_FROM`:

- at once when the summary differs from the last one sent (for the two cleanup lines only whether they are there
  counts: their number moves every hour while a queue is worked through, so it alone is no change);
- otherwise at most once every **6 hours** for an unchanged summary;
- nothing once everything is back to zero (the next occurrence is reported again at once).

The last alert (a hash of its lines and the time) is kept in `operations_state` (key `alert`). A failed send is logged
as `Operator alert not sent` and tried again next hour; it never stops maintenance.

| Line | Counted | What to do |
| --- | --- | --- |
| AI or render runs still open after 3 hours | runs queued or running, created over 3 h 15 min ago | Maintenance fails (and refunds) runs at 3 hours every 5 minutes, so it is not reaching them: is the `CONTENT` binding there, is the cron running? Look the run ID up in Workers Logs and in the `faceless-content` Workflow |
| fal / ElevenLabs / Renderer / Other: N failed runs in the last hour (codes) | failed runs of the last hour by code (section 4), from **3** up, leaving out failures caused by the request itself | Probably an outage or an account problem at that provider (section 8). The credits were refunded |
| Scheduled posts of ready videos more than 15 minutes overdue | scheduled publications of ready videos due over 15 minutes ago | The per-minute publishing stage isn't starting them: look for `Publishing is not configured` (the `PUBLISH` binding) or `Maintenance stage failed` with stage `publish` |
| Failed publications in the last hour | from **3** up | Operations groups them by network and message: a network outage, an app review change or revoked permissions |
| Social accounts that need reconnecting, marked in the last 24 hours | from **5** up | Many at once means a network revoked tokens, the app's credentials changed, or `TOKEN_ENCRYPTION_KEY` changed (never change it) |
| Video stats reads that failed in the last hour | published posts whose last stats read failed, from **5** up | The network's stats API is failing (`Post stats failed`); reads are retried at the next interval |
| Speech transcriptions that failed in the last hour | uploads whose speech status became failed (among the 5,000 newest files), from **3** up | ElevenLabs Scribe is failing (`Speech not found` with a code): `SPEECH_PERMISSION` means the API key lacks Speech to Text, `SPEECH_CREDITS` the ElevenLabs credits or quota are used up, `SPEECH_UNAVAILABLE` a bad key; the log `Scribe refused` has ElevenLabs' own reason, `SPEECH_BUSY` rate limits, `SPEECH_FILE` an unreadable file; people only lose the transcript |
| Clips made with Kling in the last 24 hours because HeyGen couldn't make them | AI clips marked `meta.fallback` (among the 5,000 newest files), from **1** up | HeyGen failed, refused or was out of API credits for them (`HeyGen clip not made, making it with Kling` in the logs has the code): top up HeyGen's API credits or check its status, or set `FAL_CLIP_MODEL` back to `kling`. The videos were made |
| Storage cleanup waiting for more than 1 day | `cleanup_tasks` of R2 files (not HeyGen copies) older than a day | R2 deletes keep failing: look for `Maintenance stage failed` with stage `cleanup`. Otherwise more was queued than the hourly cleanup deletes (1,000 files a call, for up to 30 seconds or 300 calls a pass): the count in Admin → Operations should fall hour by hour |
| HeyGen copies of presenter videos and clips not deleted at HeyGen after 1 day | `cleanup_tasks` named `heygen/…` older than a day | Not R2: HeyGen refuses or fails the deletes, or `HEYGEN_API_KEY` is missing (it is required to delete them). Check the key and HeyGen's status. Each is retried hourly and given up after two weeks (`HeyGen copy could not be deleted; remove it in HeyGen`: delete it in HeyGen by hand), also without the key |
| Work set aside for a manual check in the last 24 hours | rows in `manual_reviews` | Section 5 |
| Stripe: failed reconciliations, or paid periods overdue for renewal by over 4 days | the last nightly reconciliation's failures, plus active, non-cancelling subscriptions whose period ended over 4 days ago | Webhooks are being missed and the backstop can't read Stripe: check the endpoint, its secret and `STRIPE_SECRET_KEY` |
| Maintenance stages that failed in the last hour | stage names | Search Workers Logs for `Maintenance stage failed` with that `stage`; the log has the error name, a scrubbed message and the top of the stack |

The thresholds are constants at the top of `server/operations.ts` (`FAILURE_BURST`, `RECONNECT_BURST`,
`METRICS_BURST`).

### YouTube upload limit

Google allows the API project a number of YouTube uploads (`videos.insert` calls) a day for all customers together,
100 until it raises it through the audit and quota extension form; the day restarts at midnight Pacific time. Each
upload session YouTube opens is counted in `operations_state` (key `youtube-uploads`, by Pacific day;
`server/youtube-quota.ts`), and every five minutes maintenance compares the count with `YOUTUBE_UPLOADS_DAILY`. It
e-mails `ADMIN_EMAILS` (and logs `YouTube upload quota`):

- once a day when uploads reach **80%** of the limit: "YouTube uploads at 80% of today's limit";
- once a day when YouTube refused an upload with `quotaExceeded`: "YouTube refused uploads, daily limit reached". Those
  posts fail after three retries (about 20 minutes) with "YouTube is limiting how often this account can post", and
  people post them again after midnight Pacific time.

What to do: check the exact usage in the Google Cloud console (APIs & Services → YouTube Data API v3 → Quotas), send
the [audit and quota extension form](https://support.google.com/youtube/contact/yt_api_form) with it, and once Google
raises the limit set `YOUTUBE_UPLOADS_DAILY` to the new number (no deploy needed). Our count can differ slightly from
Google's. A failed send is logged as `YouTube quota alert not sent` and tried again five minutes later.

## 4. Failure codes

Runs store a short code (`runs.error`); people see a plain message on the video and "Your credits were refunded". The
summary groups codes by prefix: `GENERATION_` is fal, `VOICE_` and `SPEECH_` are ElevenLabs, `AVATAR_` is HeyGen, `RENDER…` and
`MEDIA_TIMEOUT` the renderer, everything else "Other". A run of kind `speech` transcribes a long video for credits (no
video is attached to it); its failure refunds the credits and the Clips page says the video couldn't be transcribed.

| Code | Meaning |
| --- | --- |
| `GENERATION_REJECTED` | fal's content filter refused a clip, or a picture twice (the operator's model, then Nano Banana 2). Caused by the request; never counted as an outage |
| `GENERATION_UNAVAILABLE` | fal refused the key, plan or balance (401/402/403, or `FAL_KEY` missing) |
| `GENERATION_BUSY` | fal rate limit (429) |
| `GENERATION_FAILED`, `GENERATION_STATUS`, `GENERATION_RESULT` | fal failed the request or its result (a busy or briefly down status check is asked again); HeyGen's clip status stayed unreachable; or the output was not a readable picture |
| `GENERATION_TIMEOUT` | fal did not finish in time (150 status checks) |
| `GENERATION_UNCERTAIN` | a fal request was claimed but its answer was lost: it may have been accepted (section 5) |
| `VOICE_UNAVAILABLE` | ElevenLabs refused the key or plan (401/402), or the key or voice is missing |
| `VOICE_BUSY` | ElevenLabs rate or concurrency limit (429), still busy after four more tries over about two minutes |
| `VOICE_FAILED` | the narration failed, or a retried step found a claimed voice without its result |
| `AVATAR_UNAVAILABLE` | HeyGen refused the key or the account has no API credits left (401/402/403, or `HEYGEN_API_KEY` missing) |
| `AVATAR_BUSY` | HeyGen rate limit (429) |
| `AVATAR_FAILED`, `AVATAR_REJECTED` | HeyGen failed the presenter video, or refused it under its content rules (caused by the request) |
| `AVATAR_TIMEOUT`, `AVATAR_UNCERTAIN` | the presenter video wasn't done in 50 minutes, or a claimed request lost its answer: HeyGen may still bill it (section 5) |
| `AVATAR_GONE` | the video's presenter was deleted, or HeyGen no longer animates it in the quality chosen |
| `SPEECH_UNAVAILABLE`, `SPEECH_BUSY`, `SPEECH_FAILED` | Scribe refused the key or plan, was rate limited, or failed transcribing a long video |
| `SPEECH_UNCERTAIN` | a paid transcription was claimed but its answer was lost: it may have been billed by ElevenLabs |
| `SPEECH_INVALID` | the video to transcribe was deleted or changed before the run started. Caused by the request |
| `RENDERER_UNAVAILABLE` | the container did not answer, or the `MEDIA_RENDERER` binding is missing |
| `RENDERER_OUTDATED` | the renderer finished a video without the sound effects it asked for: its image is older than the Worker (deployed without the container, or mid-rollout). Run **Actions → Deploy** on GitHub (or `npm run deploy` with Docker); the person tries again |
| `MEDIA_TIMEOUT` | no render finished in about 40 minutes (no free container, or a stuck render), or maintenance ended a run at 3 hours |
| `MEDIA_LOST` | the container no longer knew the job (it restarted) |
| `DEMO_STEP`, `DEMO_PAGE` | a product demo's step found nothing on the page, or a page didn't open: the owner reads which scene and step, and fixes it in the editor |
| `DEMO_BLOCKED` | the recording tried to leave its site or reach a host that is not public https; `Recording failed` in the logs has the scene and step |
| `DEMO_LATE` | the steps of a scene ran over its words by more than 2.5 s (a slow page, or too many steps): the owner gives the scene more words |
| `DEMO_UNAVAILABLE`, `DEMO_LOST`, `DEMO_TIMEOUT`, `DEMO_FAILED` | the recorder (`DemoRecorder` in Containers) did not answer, restarted, or failed: check its instances and logs (`recorder listening`, `record <id> failed <code>`) |
| `MEDIA_PROCESSING_FAILED`, `MEDIA_INVALID`, `MEDIA_NO_AUDIO`, `MEDIA_TOO_LONG`, `MEDIA_CANCELLED` | the renderer refused or failed the job; the workflow log (`Render failed`) has the run ID and FFmpeg's last error line (`detail`) |
| `MEDIA_INPUT`, `MEDIA_FORMAT`, `MEDIA_TOO_LARGE` | a file of the video is missing or unreadable. Caused by the request |
| `VIDEO_INVALID` | the stored spec no longer validates. Caused by the request |
| `STORAGE_FULL` | the owner's storage (the plan's bytes or 5,000 files) filled up while the run worked: the file it couldn't record was deleted from R2 at once. Caused by the request; a run isn't started when the storage is full already |
| `PROVIDER_REDIRECT`, `PROVIDER_URL`, `PROVIDER_DOWNLOAD` | a provider answered with a redirect or an output on an unexpected host |
| `INTERNAL` | anything else; the workflow log (`Run failed`) has the run ID |

**Music or sound effects too quiet (or too loud)** in a made video: the editor's preview plays the voice only, so
check the made video first. The container logs each mix's levels (`levels: speech -19.2 LUFS, input11 -31.0, …`: the
voice and each music or sound file as measured, `silent` for one with nothing to measure); the music and sounds are set
against the voice from those (docs/ARCHITECTURE.md, the narrated video), then by the video's volumes.

**Imports from links** fail the imported file (it shows "Can't be used" with the reason), never a run, and charge
nothing; the workflow logs `Import failed` with the code.

**Publications** store the plain message people read, not a code; Operations groups them by network and the message's
first sentence. The codes behind them (`server/social/errors.ts`): `AUTH_EXPIRED` (reconnect; the account is marked
expired), `PERMISSION` (reconnect and allow posting), `RATE_LIMITED`, `ACCOUNT_LIMITED`, `MEDIA_REJECTED` (the network
refused the video), `NOT_CONFIGURED` (app credentials or `TOKEN_ENCRYPTION_KEY` missing or refused), `NO_CHANNEL` (a
Google account without a YouTube channel), `TIMEOUT` and `INTERRUPTED` (it may have been posted: check the profile
before retrying), `NOT_READY` and `PROVIDER_ERROR`. TikTok's "only private posts" refusal for apps it has not audited
gets its own message, as does its limit on drafts waiting in a person's inbox (`spam_risk_too_many_pending_share`). Publications stuck in `publishing` for 2 hours fail with `TIMEOUT`; due posts whose video failed,
or is still being made 6 hours later, fail with "The video couldn't be made in time". Canceled posts keep no message,
except those canceled by pausing their series ("Canceled while the series was paused."): resuming the series schedules
those again. A series' episode never goes again by itself to an account where its post was canceled or failed, even
after an edit makes it again; the owner posts it there by hand (or retries the failed post).

**Stats reads** (`publications.metrics_error`): `scope` (the connection lacks the stats permission; reconnecting fixes
it), `reconnect`, `not_found` (the post was removed), `failed`.

**Series** keep why their last slot was skipped (`series.blocked`, shown on the series page): `credits`, `trial`,
`storage` (the owner's storage is full), `busy` (20 runs active) or `failed` (the writer failed three times).

## 5. Manual checks (provider work that may still bill)

fal keeps working (and billing) after Hookstreak Shorts gives up on a run. The run is failed and its credits are refunded; the
hourly stage `reviews` then sets the provider work aside in `manual_reviews`, shown under **Operations → Set aside for
a manual check** with fal's request ID:

- reason `timeout`: the run failed with `GENERATION_TIMEOUT` or `MEDIA_TIMEOUT` while a fal request it started had no
  stored result;
- reason `uncertain`: a request was claimed but no ticket was stored (`GENERATION_UNCERTAIN`; there is no request ID);
- reason `failed`: the run failed for another reason (`INTERNAL`) while fal work was open.

A presenter video still being made at HeyGen (`AVATAR_TIMEOUT`, `AVATAR_UNCERTAIN`) is set aside the same way, as
"HeyGen video <id>" (the run already asked HeyGen to delete it). So is a HeyGen Video 1 clip the run asked for
(`heygen-video-1`): once submitted, HeyGen makes it to the end and bills it.

What to do: open fal's (or HeyGen's) dashboard, find the request, and cancel it or note what it billed. Rows are kept 90 days.

Storage cleanup refuses any key outside `media/`, `library/`, `examples/` and `avatars/` (`drainCleanup`; HeyGen
copies waiting for deletion, `heygen/…`, are not files of ours and are handled apart): nothing is deleted, `Storage cleanup
refused` is logged, and the row moves to the same list (area "Storage cleanup", reason `refused`). A refused row means
a bug or a new kind of key; when a feature stores files under another prefix, extend the check and its test.

## 6. Withdrawal within 14 days

Consumers may withdraw from a paid plan within 14 days of subscribing (CRD Art. 9 and 14(3); ЗЗП чл. 50 and 55).
Before a first checkout they ask for the plan to start at once (`checkout_consents`, text and version in
`shared/withdrawal.ts`); the request is repeated on Stripe's page and confirmed by e-mail after payment (stage
`contracts` retries a failed e-mail hourly for a week).

How a customer asks: the contact form with the topic "Withdraw from my plan (14 days)" (linked from Billing, the
account deletion section of Settings, the terms and the confirmation e-mail), an e-mail, or the model form in the terms
(`/terms#withdrawal-form`). Such messages show in
Admin → Messages in amber and are also forwarded to `ADMIN_EMAILS`.

What to do: Admin → **Billing** → Withdrawal within 14 days.

1. Enter the customer's e-mail and **Check**. The app reads the subscription and its paid invoices from Stripe and
   shows the plan, the start and the deadline, what was paid (net of earlier refunds), the credits used in the paid
   period and the amount to refund.
2. Confirm that the customer withdrew in time, then **End the plan and refund**. In one action the subscription is
   cancelled in Stripe (no further charges), the period's remaining credits stop, and the amount is refunded to the
   original payment (Stripe idempotency key `withdrawal-<id>-<payment>`). The withdrawal is recorded.

The refund is `floor(paid × (quota − used) / quota)` (`withdrawalRefund` in `shared/withdrawal.ts`), where `quota` is
the paid period's credits (the month's for a monthly plan, twelve months' worth for a yearly plan) and `used` the
credits used in that period (after a change between monthly and yearly billing, in the earlier period too: what was
paid for it is in `paid`). Example: Starter monthly, $19.00 paid, 9 of 30 credits used → $13.30. Credit packs are
separate purchases and are not part of it.

Safeguards: one withdrawal per subscription; the amount must still match what the administrator saw (more use since
then answers 409 "check again"); after 14 days it is refused. If Stripe refuses the refund the plan has still ended,
the withdrawal shows "Refund by hand" and `Withdrawal refund failed` is logged: refund the rest in Stripe. A full
refund of a plan payment, or a dispute, made directly in Stripe also ends the plan by itself (webhook
`charge.refunded` / `charge.dispute.created`); refunding a credit pack only takes back its unused credits. A full
refund of anything else leaves the plan as it is and logs `Refunded charge is neither a credit pack nor a subscription
payment; check it by hand`: look the charge up in Stripe and, if the plan should end, cancel the subscription there.

## 7. Free plans (plan grants)

Admin → **Billing** → Give a plan for free gives a person a paid plan for 1, 3, 6 or 12 calendar months without
Stripe: testers, partners, support cases. Type part of their email to find the account (they need one; the results
show what each pays for and any free plan running), choose it, then the plan and how long. A grant is a
`subscriptions` row with an ID starting `grant_`, so each of its months gets its own usage window with the plan's full
credits (its unused credits don't carry over; credit packs bought and call credits given during it do), and it ends
by itself. Giving a plan again, or **Start again**, replaces a
running grant with a fresh one; **End now** ends it.

- A running grant wins over a paid plan unless the person pays for a higher one; afterwards they return to their paid
  plan or the free plan (`allowance` in `server/billing.ts`). Billing shows "Free until" and the end date.
- Grants never reach Stripe: the nightly reconciliation skips them, refunds, disputes and withdrawals never touch their
  window, and the Customer Portal is offered only for a real Stripe subscription.
- If the person also pays in Stripe, the subscription keeps billing while the grant runs; the admin page says so.

## 8. When a provider fails

Failed runs always refund their credits, and people see a plain message with a retry on the video's page; a retry
charges only the AI work still missing. A series episode whose making failed is e-mailed to its owner and is not made
again by itself.

- **fal** (`GENERATION_*`): check fal's status page and dashboard (key, balance, rate limits). `GENERATION_UNAVAILABLE`
  usually means the balance or the key; `GENERATION_BUSY` concurrency. For pictures, `FAL_IMAGE_MODEL` (for example
  `fal-ai/nano-banana-2`, `google/nano-banana-2.1` or `fal-ai/flux/schnell`) switches to another model, and `FAL_IMAGE_QUALITY` lowers GPT Image
  2.5's quality and price, both without a deploy. Check section 5 for requests that may still bill.
- **ElevenLabs** (`VOICE_*`): check the key, the plan's characters and concurrency. A voice ElevenLabs removed can be
  replaced in Admin → Voices (edit the voice, paste another ElevenLabs voice ID; videos keep the voice's ID), or
  hidden so nobody new chooses it. Forced alignment failing
  (`Narration timing unavailable`, `Forced alignment failed`) only costs exact timings; Scribe failing (`Speech not
  found`) only costs transcripts of uploads.
- **HeyGen** (`AVATAR_*`): check the API key and the account's API credits in HeyGen. A failed run asks HeyGen to
  delete the video it requested; `HeyGen copy will be deleted later` means the delete failed and is retried hourly
  (`HeyGen copy could not be deleted; remove it in HeyGen` after two weeks: delete it in HeyGen by hand). Copies
  waiting over a day have their own line in the hourly summary; with `HEYGEN_API_KEY` removed they cannot be deleted
  and are given up the same way after two weeks. A presenter
  HeyGen stopped supporting can be hidden in Admin → Presenters (its videos then fail with `AVATAR_GONE` only if they
  need a new presenter video).
- **HeyGen Video 1 clips** (`heygen-video-1`; `GENERATION_*` like fal's): a passing problem reaching HeyGen (no
  answer, a 5xx, a 429) is never counted as a failure: the request is sent again with the same Idempotency-Key, and a
  job being made is asked about again later (`HeyGen clip request failed` logs each, with its status). A clip HeyGen
  fails to make is asked for once more as a new job (`HeyGen clip failed, asking for it again`, after its copy is deleted). When HeyGen can't make
  it after all (failed twice, refused it, the key or the API credits, busy, too slow) it is made with Kling instead, for
  the same credits (`HeyGen clip not made, making it with Kling`, with the code), so the video is still made; HeyGen's
  copies are deleted and the clip is marked `meta.fallback`. The hourly summary counts those clips ("Clips made with
  Kling…"). `HeyGen clip failed` carries HeyGen's short code (`code`, e.g. `generation_failed`; `rejected: true` for a
  content filter's refusal, which is not asked of HeyGen again) and `HeyGen clip request failed` the HTTP status of a
  refused call. Check the key and the API credits in HeyGen; `FAL_CLIP_MODEL` back to `kling` switches everyone over
  without a deploy.
- **Renderer** (`RENDERER_UNAVAILABLE`, `MEDIA_TIMEOUT`, `MEDIA_LOST`): check Containers in the dashboard (instances
  running, the latest image rolled out, errors). Three containers render one job each; more work waits for a free
  one, and runs time out after about 40 minutes of waiting or rendering.
- **Workers AI** (the writer): drafts answer "We couldn't write this video right now", series slots are retried and
  then skipped with reason `failed`. The Worker's logs say why, never with the words: `Text model failed` (an error
  or, with `timeout: true`, no answer in time), `Text model gave no answer` with its `status`, a `reason`
  (`max_output_tokens`: the answer and the model's thinking did not fit) or `refused: true`, and `Text model ran out
  of room` when an answer was cut off and asked for once more with twice the room; each names its `model`. Scripts
  are written by `WRITER_MODEL` (Gemini 4 Carbon); when it has no answer the same request goes to `TEXT_MODEL` and
  `Text model fell back` is logged, so many of those mean the writer's model is failing and drafts are slow. Either
  variable switches its model without a deploy (`WRITER_MODEL` set to the text model's name turns the writer back).
- **A social network**: Operations groups failed publications by network and message. For `TIMEOUT` or `INTERRUPTED`
  ask people to check their profile before retrying, so nothing posts twice. Many reconnections at once point at the
  app's credentials or a revoked permission at the network.
- **Stripe**: if webhooks fail (the last webhook event in Operations is old), check the endpoint and its secret; the
  nightly reconciliation catches up on doubtful subscriptions, and people can trigger a re-read by returning to
  Billing.
- **E-mail**: sign-ups, confirmations and notices need the `EMAIL` binding and `EMAIL_FROM`; sign-ups answer
  "temporarily unavailable" without them.

To stop making videos (an outage or a cost problem), set `MEDIA_ENABLED=false`: new videos answer "being set up" and
series stop. Work already running finishes. Series slots missed by more than 3 hours are skipped, not made late, when
it is switched back on. Publishing of ready videos continues. `BILLING_ENABLED=false` closes checkout and credit packs;
webhooks are still processed.

## 9. Retention

Hourly stage `retention` (`server/retention.ts`) removes or clears what has expired: expired sessions, links, rate
limits and OAuth states; contact messages after 365 days; Stripe event IDs after 90 days; checkout intents 7 days
after they expired; run prompts, provider tickets, input-link tokens and voice timings 30 days after the run finished;
failed or cancelled publications' media-link tokens and tickets after 30 days; trial identifiers unused for 730 days;
evidence (terms acceptances and checkout consents of deleted accounts, withdrawals) after 5 years, abandoned checkout
consents after 30 days; and accounts never confirmed after 30 days. Maintenance also drops unfinished uploads after a
day and failed uploads after a week. The periods and the reasons are in [PRIVACY.md](PRIVACY.md); change both (and the
privacy policy) together.

## 10. Migrations and rollback

The schema is in `migrations/` (`0001_initial.sql`, then `0002_clips.sql`, which rebuilt `runs` with every row,
index and trigger to allow runs of kind `speech`). Apply new migrations **before** deploying the code that needs them
(`npm run db:remote`) and keep them additive (new tables, nullable columns, indexes, triggers), so the version already
running keeps working on the newer schema and a Worker rollback (`npx wrangler rollback`) never needs a schema
rollback. To check: `npx wrangler d1 migrations list faceless --remote` shows nothing left to apply.

D1 keeps 30 days of point-in-time history (`npx wrangler d1 time-travel info|restore faceless --timestamp=…`). A
restore replaces the whole database, including payments and credits written since: switch `REGISTRATION_ENABLED`,
`BILLING_ENABLED` and `MEDIA_ENABLED` off first, note the current bookmark, and afterwards let the nightly
reconciliation re-read doubtful subscriptions. R2 is not part of Time Travel.

## 11. Logs and privacy

- Keep Workers Logs retention (and any Logpush destination) at **30 days or less**. Logs carry user, run, video and
  publication IDs and short error codes, never prompts or provider messages.
- Request logs record full URLs, including capability links with their token (`/api/render-inputs/…?token=`,
  `/api/upload-inputs/…`, `/api/publish-media/…`) and signed download links (`/api/v1/files/…?sig=`). These are
  short-lived or tied to a running task, but limit dashboard access and don't export request logs to third parties
  without stripping query strings.
- The app's own error logs are scrubbed (`server/error-report.ts`). Unexpected errors are logged as `Request failed`
  with a reference the user sees; search for it when a user quotes it.

Useful log lines: `Run failed` (code and run ID), `Run dispatch failed; maintenance will retry`, `Episode not
started`, `Series cannot run: the CONTENT workflow binding is missing`, `Publication failed`, `Publication workflow
error`, `Publication timed out`, `Social API call failed`, `Social token renewal failed`, `Post stats failed`,
`Stripe reconciliation failed`, `Subscription price is not a configured plan`, `Paid access ended`, `Refunded charge is
neither a credit pack nor a subscription payment; check it by hand`, `Credit pack paid by an account that no longer
exists; review for refund`, `Cancelled subscription of a deleted account; review for refund`,
`Contract confirmation failed`, `MCP tool failed`.

## 12. E-mail deliverability

- [ ] Email Sending is active for the domain and its DNS records are present and verified.
- [ ] One SPF record including Cloudflare's sender (and any other service sending for the domain).
- [ ] DKIM records published and verified; DMARC `p=none` with reports first, then `quarantine` or `reject`.
- [ ] `EMAIL_FROM` (or `CONTACT_EMAIL`) is in `allowed_sender_addresses` of the `send_email` binding in `wrangler.jsonc`.
- [ ] Send a test alert: with one summary line above zero (e.g. a cleanup row older than a day in a staging database),
      the next minute-17 run e-mails `ADMIN_EMAILS`; check it lands in the inbox with `spf=pass`, `dkim=pass` and
      `dmarc=pass`.
