import { initializeApp } from 'firebase/app'
import { getAuth } from 'firebase/auth'
import { getFirestore } from 'firebase/firestore'
import { getFunctions } from 'firebase/functions'

// Web app config is public by design; access is governed by Auth and rules.
export const app = initializeApp({
  projectId: 'your-project-id',
  appId: 'YOUR_FIREBASE_APP_ID',
  apiKey: 'YOUR_FIREBASE_API_KEY',
  authDomain: 'your-project-id.firebaseapp.com',
  storageBucket: 'your-project-id.firebasestorage.app',
  messagingSenderId: 'YOUR_PROJECT_NUMBER',
})

export const auth = getAuth(app)
export const db = getFirestore(app)
export const functions = getFunctions(app, 'us-central1')
