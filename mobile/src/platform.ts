import type { KeyStore, Platform as ApiPlatform, SessionStore } from '@paywallet/core'
import * as Crypto from 'expo-crypto'
import * as SecureStore from 'expo-secure-store'
import { Platform } from 'react-native'

const DEVICE_KEY = 'pw.device'

// Readable only while the device is unlocked, and never restored to another device from a backup.
const keychain: SecureStore.SecureStoreOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }

// SecureStore keys allow only letters, digits, ".", "-" and "_".
const keyName = (key: string) => key.replace(/[^\w.-]/g, '_')

// The web build (used in development) has no keychain.
const webStore: SessionStore = {
  get: async (key) => sessionStorage.getItem(key),
  set: async (key, value) => sessionStorage.setItem(key, value),
  remove: async (key) => sessionStorage.removeItem(key),
}

const nativeStore: SessionStore = {
  get: (key) => SecureStore.getItemAsync(keyName(key), keychain),
  set: (key, value) => SecureStore.setItemAsync(keyName(key), value, keychain),
  remove: (key) => SecureStore.deleteItemAsync(keyName(key), keychain),
}

const nativeKeys: KeyStore = {
  getItem: (key) => SecureStore.getItem(keyName(key), keychain),
  setItem: (key, value) => SecureStore.setItem(keyName(key), value, keychain),
  removeItem: (key) => void SecureStore.deleteItemAsync(keyName(key), keychain),
}

async function deviceId(): Promise<string> {
  if (Platform.OS === 'web') return 'web-dev'
  let id = await SecureStore.getItemAsync(DEVICE_KEY, keychain)
  if (!id) {
    id = Crypto.randomUUID()
    await SecureStore.setItemAsync(DEVICE_KEY, id, keychain)
  }
  return id
}

export const API_URL = process.env.EXPO_PUBLIC_API_URL ?? 'https://localhost/api'

/** The web app, which hosts the legal documents the stores link to. */
export const WEB_URL = process.env.EXPO_PUBLIC_WEB_URL ?? API_URL.replace(/\/api\/?$/, '')

export const mobilePlatform: ApiPlatform = {
  baseUrl: API_URL,
  store: Platform.OS === 'web' ? webStore : nativeStore,
  pendingKeys: Platform.OS === 'web' ? sessionStorage : nativeKeys,
  deviceId,
}

/** The shared API client creates idempotency keys with crypto.randomUUID, which Hermes does not provide. */
export function installCryptoPolyfill() {
  const target = globalThis as unknown as { crypto?: { randomUUID?: () => string } }
  if (!target.crypto?.randomUUID) {
    target.crypto = Object.assign(target.crypto ?? {}, { randomUUID: Crypto.randomUUID })
  }
}
