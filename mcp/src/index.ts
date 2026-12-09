import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { Http } from './api/http.js'
import { PayWalletApi } from './api/paywallet.js'
import { Session } from './api/session.js'
import { loadConfig, type Config } from './config.js'
import { IntentStore } from './intents/store.js'
import { createServer } from './server.js'

let config: Config
try {
  config = loadConfig(process.env)
} catch (error) {
  console.error((error as Error).message)
  process.exit(1)
}

const http = new Http(config.apiUrl, config.requestTimeoutMs)
const session = new Session(http, config.auth)
const deps = {
  config,
  session,
  api: new PayWalletApi(http, session, { simulateLostResponse: config.simulateLostResponse }),
  store: new IntentStore(config.stateFile),
}

// Session and intents live outside the factory so they outlast any single connection.
serveStdio(() => createServer(deps))
