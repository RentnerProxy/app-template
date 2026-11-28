import {
    currentProtocolVersion,
    negotiateVersions,
    parseProtocolDocument,
    type NegotiatedVersions,
} from '@rentnerproxy/app-contracts'

import { isRecord } from '@/lib/greeting.ts'

import appConfig from '../../app.config.json'
import { readJson } from './json.ts'

/**
 * The protocol versions this app runs with. The platform negotiates them with the same rule from
 * the manifest's `requires` ranges: the lower bound of each range, at most the offered version.
 * The offer here is the protocol of the contract package this build uses, so a manifest that asks
 * for more than the build knows throws at startup. `>=1.0.0 <2.0.0` negotiates 1.0.0 on every
 * platform of major 1, so installed apps keep running when the platform adds a protocol version.
 * Raise a lower bound only together with code that needs the newer protocol.
 */
export const supportedVersions = negotiateVersions(appConfig.requires, {
    platformApi: currentProtocolVersion,
    appProtocol: currentProtocolVersion,
    uiBridge: currentProtocolVersion,
})

/** The protocol version the app reports at readiness: exactly the negotiated one. */
export const protocolVersion = supportedVersions.appProtocol

/** Whether a `versions` object names exactly the negotiated versions, without extra members. */
export function matchesVersions(value: unknown, expected: NegotiatedVersions): boolean {
    return (
        isRecord(value) &&
        Object.keys(value).length === Object.keys(expected).length &&
        value.appProtocol === expected.appProtocol &&
        value.platformApi === expected.platformApi &&
        // Present exactly when the manifest declares a UI.
        value.uiBridge === expected.uiBridge
    )
}

function bootstrapStream() {
    const descriptor = process.env.RENTNERPROXY_APP_BOOTSTRAP_FD
    if (descriptor === '0') return Bun.stdin.stream()
    // The isolated Marketplace check passes its bootstrap on inherited fd 3.
    if (descriptor === undefined && Bun.argv.length === 3 && Bun.argv[2] === 'serve') {
        return Bun.file(3).stream()
    }
    throw new Error('Missing bootstrap')
}

/** Validate a bootstrap descriptor and keep only what the app needs. */
export function parseBootstrap(document: unknown) {
    // The contract checks the descriptor shape, socket paths and distinct credentials.
    const value = parseProtocolDocument('BootstrapDescriptor', document)
    if (
        value.appId !== appConfig.id ||
        value.runtimeProfile !== appConfig.requires.runtimeProfile ||
        // The platform tells exactly the negotiated versions; any other version is refused.
        !matchesVersions(value.versions, supportedVersions)
    ) {
        throw new Error('Invalid bootstrap')
    }
    return {
        appId: value.appId,
        installationId: value.installationId,
        generation: value.generation,
        runtimeProfile: value.runtimeProfile,
        versions: supportedVersions,
        appSocket: value.appSocket,
        appAuthorization: Buffer.from(`Bearer ${value.appCredential}`),
        coreSocket: value.coreSocket,
        coreAuthorization: `Bearer ${value.coreCredential}`,
    }
}

export async function readBootstrap() {
    return parseBootstrap(await readJson(bootstrapStream()))
}
