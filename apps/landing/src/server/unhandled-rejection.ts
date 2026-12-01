import { definePlugin } from 'nitro'
import { onUnhandledRejection } from '../lib/unhandled-rejection'

// Registered in vite.config.ts (`nitro({ plugins })`). Amplify runs this
// server as a plain Node process, so this listener replaces Node's default
// exit on an unhandled rejection.
export default definePlugin(() => {
  process.on('unhandledRejection', onUnhandledRejection)
})
