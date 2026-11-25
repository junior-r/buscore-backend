import { describe, expect, it } from 'vitest';
import { evaluateUpload, updateDecision, type ApkInspection } from './apk-release';

const PIN = 'c0e78c188387ef346b7c94329c35e62e6be33e0e96cc52f4625836a3f599c6a1';
const apk: ApkInspection = {
  packageName: 'dev.juniorz.buscore',
  versionCode: 5,
  versionName: '0.5.0',
  minSdk: 29,
  signingCertSha256: [PIN],
  sha256: 'a'.repeat(64),
  sizeBytes: 1000,
};
const policy = { packageName: 'dev.juniorz.buscore', pinnedCerts: [PIN] };

describe('evaluateUpload', () => {
  it('accepts our package, signed by the pinned key, with a newer versionCode', () => {
    expect(evaluateUpload(apk, policy, 4)).toEqual({ ok: true });
    expect(evaluateUpload(apk, policy, null)).toEqual({ ok: true });
  });

  it.each([
    [{ ...apk, packageName: 'com.evil' }, policy, 4, 'WRONG_PACKAGE'],
    [{ ...apk, signingCertSha256: ['f'.repeat(64)] }, policy, 4, 'UNTRUSTED_SIGNER'],
    [{ ...apk, signingCertSha256: [PIN, 'f'.repeat(64)] }, policy, 4, 'UNTRUSTED_SIGNER'], // every signer must be pinned
    [apk, { ...policy, pinnedCerts: [] }, 4, 'UNTRUSTED_SIGNER'], // no pin → nothing publishable
    [apk, policy, 5, 'VERSION_NOT_NEWER'],
  ])('rejects %#', (input, p, latest, reason) => {
    expect(evaluateUpload(input as ApkInspection, p, latest)).toMatchObject({ ok: false, reason });
  });
});

describe('updateDecision', () => {
  it('offers newer versions and forces them below the minimum supported version', () => {
    expect(updateDecision(4, { versionCode: 5, minSupportedVersionCode: 0 })).toEqual({ updateAvailable: true, mandatory: false });
    expect(updateDecision(3, { versionCode: 5, minSupportedVersionCode: 4 })).toEqual({ updateAvailable: true, mandatory: true });
    expect(updateDecision(5, { versionCode: 5, minSupportedVersionCode: 5 })).toEqual({ updateAvailable: false, mandatory: false });
    expect(updateDecision(5, null)).toEqual({ updateAvailable: false, mandatory: false });
  });
});
