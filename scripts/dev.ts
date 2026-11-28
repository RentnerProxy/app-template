import { join } from 'node:path'

import { buildUi } from './build-ui.ts'
import { startDevHost } from './dev/host.ts'

const root = join(import.meta.dir, '..')
const uiDirectory = join(root, 'dist/dev-ui')
// Optional: a disposable PostgreSQL superuser URL for the app database.
const databaseAdminUrl = process.env.APP_DEV_DATABASE_URL
const shutdown = new AbortController()
const stopped = Promise.withResolvers<void>()
const stop = () => {
    shutdown.abort()
    stopped.resolve()
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)

try {
    await buildUi(uiDirectory)
    shutdown.signal.throwIfAborted()
    // The host startup stops what it already started when the signal aborts.
    const host = await startDevHost({
        uiDirectory,
        dataDirectory: join(root, '.app-dev/data'),
        ...(databaseAdminUrl && { databaseAdminUrl }),
        signal: shutdown.signal,
    })
    try {
        console.log('Local Platform stub running at ' + host.url.href)
        const code = await Promise.race([host.exited, stopped.promise])
        if (code !== undefined) throw new Error('Greeting app stopped with exit code ' + code)
    } finally {
        await host.stop()
    }
} catch (error) {
    // A stop before the host started ends the launcher without starting it.
    if (error !== shutdown.signal.reason) throw error
} finally {
    process.removeListener('SIGINT', stop)
    process.removeListener('SIGTERM', stop)
}
