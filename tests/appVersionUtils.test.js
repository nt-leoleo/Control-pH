import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compareVersions,
  isVersionNewer,
  normalizeVersionString,
  resolveInstalledVersion
} from '../src/appVersionUtils.js';

test('only treats a strictly greater remote version as an update', () => {
  assert.equal(isVersionNewer('5.2.3', '5.2.2'), true);
  assert.equal(isVersionNewer('5.2.2', '5.2.2'), false);
  assert.equal(isVersionNewer('5.2.1', '5.2.2'), false);
});

test('compares versions with different segment counts and optional v prefix', () => {
  assert.equal(compareVersions('v5.2.3', '5.2'), 1);
  assert.equal(compareVersions('5.2.0', '5.2'), 0);
  assert.equal(normalizeVersionString('release'), null);
});

test('does not report an update when the installed version is unknown', () => {
  assert.equal(isVersionNewer('5.2.3', null), false);
});

test('prefers the running OTA bundle version over the native APK version', () => {
  assert.equal(
    resolveInstalledVersion({
      appVersion: '5.2.3',
      bundleVersion: 'builtin',
      nativeVersion: '5.2.0'
    }),
    '5.2.3'
  );
});
