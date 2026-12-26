/**
 * The server part of the prompt box at the foot of the page: a visitor asks how bloomwinnow works, or says what should be
 * different. The whole of it is shared with the sibling sites and lives in wikiware/, which is never edited here; what is this site's own is in
 * wikiware.settings.js. It is a functions codebase of its own, so that deploying it never touches the council in functions/:
 *
 *   firebase deploy --only functions:box
 */
const { onRequest } = require('firebase-functions/v2/https')
require('firebase-admin').initializeApp()
const site = require('./wikiware/site')

exports.wikiware = onRequest({ ...site.options, region: 'us-central1' }, site.handler)
