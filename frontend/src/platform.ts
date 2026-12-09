import type { Platform, SessionStore } from '@paywallet/core'

// The refresh token is kept per tab in sessionStorage, so closing the tab ends the session; it never goes to
// localStorage, where it would outlive the browser session.
const DEVICE_KEY = 'pw.device'

function tabStorage(): Storage | null {
  try {
    return window.sessionStorage
  } catch {
    return null
  }
}

const tabStore: SessionStore = {
  get: async (key) => tabStorage()?.getItem(key) ?? null,
  set: async (key, value) => tabStorage()?.setItem(key, value),
  remove: async (key) => tabStorage()?.removeItem(key),
}

export const webPlatform: Platform = {
  baseUrl: '/api',
  store: tabStore,
  pendingKeys: tabStorage(),
  deviceId: async () => {
    try {
      let id = window.localStorage.getItem(DEVICE_KEY)
      if (!id) {
        id = crypto.randomUUID()
        window.localStorage.setItem(DEVICE_KEY, id)
      }
      return id
    } catch {
      return 'unknown'
    }
  },
}
