# bloomwinnow

Ask several AIs at once, let them grade each other blind, and get one answer written by the winner.

Try it: [bloomwinnow.web.app](https://bloomwinnow.web.app). It answers with free models, without an account.

1. **Bloom.** Your prompt goes to every seat of a council you pick: free models, models on your own OpenRouter or provider key, or
   whole agents (Hermes, Codex, OpenCode, Goose and others) running on free models.
2. **Winnow.** Every seat grades all the answers without knowing whose they are, its own included, which is then not counted. Majority
   judgment ranks them, so one odd grade can't decide.
3. **Write.** The best-ranked seat writes the final answer from all of them.

The row at the foot of the page is for the page itself: ask how it works, or say what should look different. A change shows only in your
own browser and can be undone.

Nothing is hidden: turn off the clean view and the page shows every message that was sent, to whom, when, what came back and every grade.

## What is in this copy

This is a copy of the working code without its keys, accounts and project names. It leaves out the programmatic API and the paid jobs built
on it, and the tests. Comments that say § point to a design document that isn't here either.

The code can also ask the AI programs and websites you are signed in to on a computer of your own, through a separate program that you pair
in the settings. That program isn't public yet. Until a machine is paired, that part does nothing.

```
src/                 the page: React, TypeScript, Tailwind
  shell/             the main area and its four panels
  council/           who sits on the council, and what the page knows about models
functions/src/       the server: Firebase Functions
  run.ts             one turn from start to end: respond, grade, rank, write
  engine/            majority judgment
  prompts.ts         what the seats are asked
  cascade.ts         free models, and the next one when one fails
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
   (`grep -rn "your-project-id\|YOUR_PROJECT_NUMBER" .` finds them).
2. `cp .env.example .env` and fill it in. Free models need only the two keys at its top.
3. Install, send the secrets and deploy:

   ```bash
   npm install && npm --prefix functions install && npm --prefix box install
   npm run secrets
   npm run build
   firebase deploy
   ```

4. The list of models is made once a day. To have it at once, run the `refreshCatalog` job in Google Cloud Scheduler.
5. For the agents: `npm run harnesses:publish`, then `sh hermes/deploy.sh` and `sh runner/deploy.sh`.

A visitor gets 5 runs a day, a signed-in one 40, and one with an OpenRouter key of their own as many as they like (`functions/src/quota.ts`).

## License

CC0 1.0: public domain. See [LICENSE.md](LICENSE.md) for the one font that isn't ours.
