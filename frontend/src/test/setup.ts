import '@testing-library/jest-dom/vitest'
import { session } from '@paywallet/core'
import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'
import { webPlatform } from '../platform'

session.configure(webPlatform)

// Testing Library only unmounts between tests on its own when vitest globals are enabled.
afterEach(() => {
  cleanup()
  session.end()
  window.sessionStorage.clear()
})
