import { useCallback, useEffect, useState } from 'react'
import {
  GoogleAuthProvider,
  linkWithPopup,
  onAuthStateChanged,
  signInAnonymously,
  signInWithCredential,
  signInWithPopup,
  signOut as fbSignOut,
  type User,
} from 'firebase/auth'
import { auth } from '../firebase'

/** Dev only: a recorded run signs nobody in, or every look at one would leave an anonymous account in the real project. */
const RECORDED = import.meta.env.DEV && new URLSearchParams(location.search).has('fixture')

/**
 * Every visitor is signed in anonymously on load. Adding a secret requires a Google
 * account; linking upgrades the anonymous account in place so history is kept.
 */
export function useAuth() {
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    if (RECORDED) return setLoading(false)
    return onAuthStateChanged(auth, (u) => {
      setUser(u)
      setLoading(false)
      if (!u) signInAnonymously(auth).catch(console.error)
    })
  }, [])

  const signInWithGoogle = useCallback(async () => {
    const provider = new GoogleAuthProvider()
    const current = auth.currentUser
    if (current?.isAnonymous) {
      try {
        await linkWithPopup(current, provider)
        return
      } catch (err) {
        // The Google account already exists as a user: sign in to it instead of linking.
        const code = (err as { code?: string }).code
        if (code === 'auth/credential-already-in-use' || code === 'auth/email-already-in-use') {
          const cred = GoogleAuthProvider.credentialFromError(err as never)
          if (cred) {
            await signInWithCredential(auth, cred)
            return
          }
        }
        throw err
      }
    }
    await signInWithPopup(auth, provider)
  }, [])

  const signOut = useCallback(() => fbSignOut(auth), [])

  return { user, loading, isAnonymous: !user || user.isAnonymous, signInWithGoogle, signOut }
}
