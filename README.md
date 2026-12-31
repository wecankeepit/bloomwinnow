# bloomwinnow

Ask several AIs at once, let them grade each other blind, and get one answer written by the winner.

Try it: [bloomwinnow.com](https://bloomwinnow.com). It answers with free models, without an account.

1. **Bloom.** Your prompt goes to every seat of a council you pick: free models, models on your own OpenRouter account or provider keys, or
   whole agents (Hermes, Codex, OpenCode, Goose and others) running on free models.
2. **Winnow.** Every seat grades all the answers without knowing whose they are, its own included, which is then not counted. Majority
   judgment ranks them, so one odd grade can't decide.
3. **Write.** The best-ranked seat writes the final answer from all of them.

The row at the foot of the page is for the page itself: ask how it works, or say what should look different. A change shows only in your
own browser and can be undone.

Nothing is hidden: turn off the clean view and the page shows every message that was sent, to whom, when, what came back and every grade.

## What is in this copy

This is a copy of the working code without its keys, accounts and project names. It leaves out the tests and one switched-off
part that let its maker's other projects make paid calls. Comments that say § point to a design document that isn't here either.

The code can also ask the AI programs and websites you are signed in to on a computer of your own, through a separate program,
[onebrowser](https://github.com/wecankeepit/onebrowser), that you pair in the settings. Until a machine is paired, that part does nothing.

Your provider keys live in onebrowser too, not here: it hands this app a locked copy of each key you choose to share, opened only for a call.
The one account you connect here directly is OpenRouter. Without onebrowser you have the free models and OpenRouter.

Other websites can offer their visitors the same: a small window, `/ask-for.html`, asks the visitor's own computer and hands the answer back
to the site. The visitor signs in and says yes in that window, so the site never sees the account. The prompt box at the foot of this page
offers it too, as "Continue with onebrowser".

## Ask it from your own programs

Sign in, open the settings and make a bloomwinnow API key. It is shown once, and it starts at most 40 runs a day unless you change that.

- `POST /v1/runs` starts a council with the seats you name. It works with free models and with your own provider keys.
- `POST /v1/ask` asks for one answer to text, images, sound or a video. It uses the AI plans you already pay for, so it needs a paired
  computer. A paid call happens only if you ask for one, on your own key, under a limit in dollars that you send with it.
- `/mcp` offers the same to AI agents, as an MCP server.
- `GET /v1/key` says which key you are using and how much of it is left today. It starts nothing.

Send the key as `Authorization: Bearer <key>`. [vid2lang](https://github.com/wecankeepit/vid2lang) asks for its answers this way when you
choose bloomwinnow in its settings.

### Voices, videos and decisions

These cost money or use up a plan, so they stay off until you, signed in with Google, open the settings, set a monthly limit under
"Paid features" and switch each one on for the API keys that may use it. You pay on your own accounts, never on anybody else's.

- **Voices:** `POST /v1/ask` with `{ "need": { "out": "audio" }, "text", "voice": { "model" }, "spend": { "allowPaid": true, "capUsd" }, "requestId" }`
  reads a text aloud. `GET /v1/voices` lists the voices and what they cost. It pays with a Google, DeepInfra, fal or Fish Audio key that you
  share from onebrowser.
- **Videos:** the same call with `{ "need": { "out": "video" }, "maker", "shape", "prompt", "spend", "requestId" }` has a video made by
  `openrouter/<model>`, `fal/<endpoint>` or `heygen/video-agent`. With `"measure": true` in `spend` it only tells the price. The makers
  `plan/gemini`, `plan/codex`, `plan/claude-code` and `plan/opencode` use a plan you already have, through onebrowser, and take no `spend`.
- **Decisions:** `POST /v1/decide` answers yes or no, a choice or a score about a document, on your OpenCode Go plan.

The most a voice or video may cost is set aside before anything is sent, and nothing is sent past your limit. Two things a limit here can't
stop: HeyGen may make a video longer than you asked, and OpenCode bills past your plan if "Use balance" is on there.

"Paid features" is new. It has not yet been tried on the live site, with a second person's account or with another person's Google key, so
start with a small limit.

```
src/                 the page: React, TypeScript, Tailwind
  shell/             the main area and its four panels
  ask/               the window that lets another website ask a visitor's own subscriptions
  council/           who sits on the council, and what the page knows about models
functions/src/       the server: Firebase Functions
  run.ts             one turn from start to end: respond, grade, rank, write
  engine/            majority judgment
  prompts.ts         what the seats are asked
  cascade.ts         free models, and the next one when one fails
  api.ts, mcp.ts     the same council for your own programs
  speak*, make*      voices and videos, paid on a person's own accounts
  decide*            decisions about a document, on a person's own plan
  paidlimits.ts      each person's monthly limits for these
  sites.ts           other websites allowed to ask this council
box/                 the small prompt box at the foot of the page, for changing the page and asking about it
runner/, hermes/     the agents, as two Cloud Run services (both optional)
data/harnesses.json  the list of AI agents the page offers
firestore.rules      who may read what
```

## Run your own

You need Node.js 22, the [Firebase CLI](https://firebase.google.com/docs/cli) and a Firebase project on the Blaze plan, with Firestore,
Storage, Functions, Hosting, and sign-in with Google and Anonymous turned on.

1. Put your project's web settings in `src/firebase.ts`, and replace `your-project-id` and `YOUR_PROJECT_NUMBER` everywhere else
   (`grep -rn "your-project-id\|YOUR_PROJECT_NUMBER" .` finds them). If you have a domain of your own, put it in place of
   `your-domain.example` too.
2. `cp .env.example .env` and fill it in. Free models need only the two keys at its top.
3. Install, send the secrets and deploy:

   ```bash
   npm install && npm --prefix functions install && npm --prefix box install
   npm run secrets
   npm run build
   firebase deploy
   ```

4. The list of models is made once a day. To have it at once, run the `refreshCatalog` job in Google Cloud Scheduler.
5. Finished voice and video jobs carry the day they expire. To have Firestore delete them, turn on its time-to-live for the field `expireAt` of
   the collections `speakJobs` and `makeJobs`.
6. For the agents: `npm run harnesses:publish`, then `sh hermes/deploy.sh` and `sh runner/deploy.sh`.

To use provider keys you keep in onebrowser, make the lock once, before you pair a machine: `node scripts/seal-keygen.mjs`, then
`npm run secrets -- SEAL_PRIVATE_KEY` and deploy the functions. It writes the private half to `.env` and never shows it; the public half goes
in `functions/src/seal-public.json`, which you commit.

A visitor gets 5 runs a day, a signed-in one 40, and one with an OpenRouter key of their own as many as they like (`functions/src/quota.ts`).

## License

CC0 1.0: public domain. See [LICENSE.md](LICENSE.md) for the one font that isn't ours.
