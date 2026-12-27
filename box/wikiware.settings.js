/** What the shared wikiware files (box/wikiware/, src/wikiware/) need to know about this site. Every key is explained in wikiware/settings.js and site.js. */
// Stays this one: the key the box shows the council is made from it (wikiware/free.js), and another address would make another key.
const ADDRESS = 'https://your-project-id.web.app'

module.exports = {
  site: {
    address: ADDRESS,
    label: 'bloomwinnow', // as OpenRouter shows it to a visitor who signs in there
    origins: [ADDRESS, 'https://your-domain.example', 'https://your-project-id.firebaseapp.com'],
    back: '/',
  },

  /* Marks that go into hashes and seals. Changing one signs visitors out or starts their day's count again. `work` is `name` in src/wikiwareBox.ts. */
  marks: { ip: 'bloomwinnow', work: 'bloomwinnow', seal: 'bloomwinnow' },
  secrets: ['BOX_SEAL'],

  /* For free AI only: what runs on a visitor's own account is theirs to limit. A turn asks a model up to five times, most often once or twice. */
  limits: { address: 20, all: 100 },

  web: { agent: 'wikiware-pictures/1.0 (https://github.com/wecankeepit/bloomwinnow)' },

  /* Free models, asked of this same project's council the way its other client sites ask it (§17): under an address of the box's own, where no
     page is served, since the page's own address is not a client site. The key is the page's public configuration.
     functions/src/sites.ts has the entry for that address, with its limits. */
  gateway: {
    web: { projectId: 'your-project-id', apiKey: 'YOUR_FIREBASE_API_KEY' },
    catalog: 'https://firestore.googleapis.com/v1/projects/your-project-id/databases/(default)/documents/system/catalog?mask.fieldPaths=models',
    origin: 'https://box.your-project-id.web.app',
  },

  /* A visitor's own GitHub Copilot plan needs an OAuth app for this site first. Without an id it is shown as coming soon. */
  copilot: { clientId: '' },

  box: {
    about: `bloomwinnow sends one question to several AI models (the council), has each of them grade all the answers without being told whose they are, and has the \
best-ranked one write the final answer. Its motto is "better than any lone AI agent". The larger prompt box, in the panel right above yours, is where questions \
go to the council; yours is about bloomwinnow itself. The main area shows the conversation. Panels slide in from its four sides, opened by round arrow buttons: \
past conversations on the left, the council of models with its settings and keys at the top, the prompt box at the bottom. Free models need no account.`,
    look: `It is a React app styled with Tailwind; the dark theme is the class "dark" on the html element. Many letter sizes are fixed in px, so html or body alone \
changes little: for larger text, set the size on the elements that hold text.`,
    source: { repo: 'wecankeepit/bloomwinnow', files: /^(README\.md|src\/.*\.(tsx?|css)|functions\/src\/.*\.ts|box\/[^/]+\.js|(runner|hermes)\/[^/]+\.(mjs|py|md))$/ },
  },
}
