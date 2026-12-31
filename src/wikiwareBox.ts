/**
 * The prompt box at the foot of the page, for changing bloomwinnow and asking about it (run-contract §18). It is shared with the sibling sites
 * (src/wikiware/, never edited here) and stands outside what React draws: the shell leaves it --wikiware-room.
 *
 * This page shows people's own conversations and keys. So the model gets only the words on controls outside data-private, and the record of a
 * visit holds shapes and no words.
 */
import { BLOOMWINNOW } from './wikiware/account.js'
import { startSite } from './wikiware/site.js'

export const startBox = () =>
  startSite({
    name: 'bloomwinnow',
    server: 'https://us-central1-your-project-id.cloudfunctions.net/wikiware',
    room: 'site',
    gateway: BLOOMWINNOW,
    tab: BLOOMWINNOW.tab,
    answers: '#results',
    // How the page came to be, beside its fixed parts and never beside anybody's own words (annotations.json, story.parts.json).
    story: '/story.json',
    words: 'controls',
    watch: { words: 'public' },
    // Notices, costs and refusals are all role="status"; sign-in and keys carry data-keep.
    protect: ['[role="status"]:not(wikiware-answers *)', '[data-keep]'],
    suggestions: ['How are the answers graded?', 'Make the text larger', 'Give it a warm paper look'],
  })
