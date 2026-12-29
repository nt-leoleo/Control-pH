export const normalizeVersionString = (version) => {
  const normalized = String(version || '')
    .trim()
    .replace(/^[vV]/, '')
    .split(/[+-]/)[0];

  return /^\d+(?:\.\d+)*$/.test(normalized) ? normalized : null;
};

export const compareVersions = (leftVersion, rightVersion) => {
  const left = normalizeVersionString(leftVersion);
  const right = normalizeVersionString(rightVersion);
  if (!left || !right) return null;

  const leftParts = left.split('.').map(Number);
  const rightParts = right.split('.').map(Number);
  const partCount = Math.max(leftParts.length, rightParts.length);

  for (let index = 0; index < partCount; index += 1) {
    const difference = (leftParts[index] || 0) - (rightParts[index] || 0);
    if (difference !== 0) return difference > 0 ? 1 : -1;
  }

  return 0;
};

export const isVersionNewer = (remoteVersion, installedVersion) =>
  compareVersions(remoteVersion, installedVersion) === 1;

export const resolveInstalledVersion = ({ appVersion, bundleVersion, nativeVersion }) => {
  const versionFromRunningApp = normalizeVersionString(appVersion);
  if (versionFromRunningApp) return versionFromRunningApp;

  const versionFromBundle = normalizeVersionString(bundleVersion);
  if (versionFromBundle) return versionFromBundle;

  if (String(bundleVersion).toLowerCase() === 'builtin') {
    return normalizeVersionString(nativeVersion);
  }

  return null;
};
