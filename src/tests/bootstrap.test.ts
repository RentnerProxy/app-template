import { expect, test } from 'bun:test'

import { negotiateVersions } from '@rentnerproxy/app-contracts'

import app from '../../app.config.json'
import {
    matchesVersions,
    parseBootstrap,
    protocolVersion,
    supportedVersions,
} from '../server/bootstrap.ts'

const negotiated = { appProtocol: '1.0.0', platformApi: '1.0.0', uiBridge: '1.0.0' }

function offer(version: string) {
    return { platformApi: version, appProtocol: version, uiBridge: version }
}

function descriptor(versions: Record<string, string> = negotiated) {
    return {
        formatVersion: 1,
        appId: app.id,
        installationId: 'greeting-fixture',
        generation: 1,
        runtimeProfile: app.requires.runtimeProfile,
        versions,
        appSocket: '/run/app/app.sock',
        coreSocket: '/run/app/core.sock',
        appCredential: 'a'.repeat(43),
        coreCredential: 'b'.repeat(43),
    }
}

test('A platform offering protocol 1.0.0 or 1.1.0 negotiates 1.0.0 for the manifest', () => {
    // The lower bound of each range, so the app keeps 1.0.0 on a 1.1.0 platform.
    expect(negotiateVersions(app.requires, offer('1.0.0'))).toEqual(negotiated)
    expect(negotiateVersions(app.requires, offer('1.1.0'))).toEqual(negotiated)
    expect(supportedVersions).toEqual(negotiated)
    expect(protocolVersion).toBe('1.0.0')
})

test('A manifest requiring platform API 2.0.0 is refused by a platform of major 1', () => {
    const requires = { ...app.requires, platformApi: '>=2.0.0 <3.0.0' }
    for (const version of ['1.0.0', '1.1.0']) {
        expect(() => negotiateVersions(requires, offer(version))).toThrow(
            'The environment does not offer the protocol versions the manifest requires.',
        )
    }
})

test('The bootstrap accepts exactly the negotiated versions', () => {
    const accepted = parseBootstrap(descriptor())
    expect(accepted.versions).toEqual(negotiated)
    expect(accepted.installationId).toBe('greeting-fixture')
})

test('The bootstrap refuses versions the platform did not negotiate for this manifest', () => {
    const others = [
        // A 1.1.0 platform negotiates 1.0.0 for this manifest and never tells it 1.1.0.
        offer('1.1.0'),
        { ...negotiated, appProtocol: '1.1.0' },
        { ...negotiated, platformApi: '1.1.0' },
        { ...negotiated, uiBridge: '1.1.0' },
        { appProtocol: '1.0.0', platformApi: '1.0.0' },
    ]
    for (const versions of others) {
        expect(() => parseBootstrap(descriptor(versions))).toThrow('Invalid bootstrap')
    }
    expect(() => parseBootstrap({ ...descriptor(), appId: 'rentnerproxy.other' })).toThrow(
        'Invalid bootstrap',
    )
})

test('The platform context must name the negotiated versions too', () => {
    expect(matchesVersions(negotiated, supportedVersions)).toBe(true)
    expect(matchesVersions({ ...negotiated, platformApi: '1.1.0' }, supportedVersions)).toBe(false)
    expect(matchesVersions({ ...negotiated, extra: '1.0.0' }, supportedVersions)).toBe(false)
    expect(matchesVersions(null, supportedVersions)).toBe(false)
    // A backend-only app negotiates no UI bridge and must not be told one.
    const { uiBridge: _uiBridge, ...backend } = negotiated
    expect(matchesVersions(backend, backend)).toBe(true)
    expect(matchesVersions(negotiated, backend)).toBe(false)
})
