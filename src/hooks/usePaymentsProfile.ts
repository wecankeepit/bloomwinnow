import { useEffect, useState } from 'react'
import { doc, onSnapshot } from 'firebase/firestore'
import { db } from '../firebase'
import { PAYMENTS_PROFILE, parseProfile, type Profile } from '../../functions/src/payg'

export function usePaymentsProfile(uid: string | undefined, anonymous: boolean, paired: boolean): Profile | undefined {
  const [profile, setProfile] = useState<Profile>()
  const on = PAYMENTS_PROFILE && !!uid && !anonymous && paired
  useEffect(() => {
    setProfile(undefined)
    if (!on) return
    return onSnapshot(
      doc(db, `users/${uid}/bridge/v1/profile/current`),
      (s) => setProfile(s.exists() ? parseProfile(s.data()) : undefined),
      () => setProfile(undefined),
    )
  }, [uid, on])
  return on ? profile : undefined
}
