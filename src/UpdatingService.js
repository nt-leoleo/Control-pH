import { Capacitor } from '@capacitor/core';
import { CapacitorUpdater } from '@capgo/capacitor-updater';
import { getLatestAppVersion } from './appVersionService';
import {
  compareVersions,
  isVersionNewer,
  normalizeVersionString,
  resolveInstalledVersion
} from './appVersionUtils';

const BUILD_VERSION = import.meta.env.VITE_APP_VERSION;

function isUpdaterPluginAvailable() {
  if (!Capacitor.isNativePlatform()) return false;

  try {
    return Boolean(
      CapacitorUpdater &&
      typeof CapacitorUpdater.download === 'function' &&
      typeof CapacitorUpdater.set === 'function'
    );
  } catch {
    return false;
  }
}

function ensureUpdaterPluginAvailable() {
  if (!Capacitor.isNativePlatform()) {
    throw new Error('Las actualizaciones OTA solo están disponibles en la app nativa.');
  }
  if (!isUpdaterPluginAvailable()) {
    throw new Error('El plugin CapacitorUpdater no está disponible en Android.');
  }
}

async function getNativeAppVersion() {
  if (!Capacitor.isNativePlatform()) {
    return normalizeVersionString(BUILD_VERSION);
  }

  const appVersion = document.querySelector('meta[name="app-version"]')?.content;
  const versionFromRunningApp = normalizeVersionString(appVersion);
  if (versionFromRunningApp) return versionFromRunningApp;

  try {
    const current = await CapacitorUpdater.current();
    const installedVersion = resolveInstalledVersion({
      bundleVersion: current?.bundle?.version,
      nativeVersion: current?.native
    });
    if (installedVersion) return installedVersion;
  } catch (error) {
    console.warn('[OTA] No se pudo leer el bundle instalado:', error?.message || error);
  }

  console.warn('[OTA] No hay una version instalada confiable; se omite el aviso.');
  return null;
}

export const UpdatingService = {
  async checkForUpdates() {
    try {
      if (!Capacitor.isNativePlatform()) {
        return false;
      }

      const localVersion = await getNativeAppVersion();
      const remoteData = await getLatestAppVersion();
      const remoteVersion = remoteData.version;

      console.log(`[OTA] Version remota: ${remoteVersion} | Local: ${localVersion}`);

      if (!remoteData.isActive || !isVersionNewer(remoteVersion, localVersion)) {
        return false;
      }

      return {
        available: true,
        version: remoteVersion,
        localVersion,
        zipUrl: remoteData.zipUrl || null,
        apkUrl: remoteData.apkUrl || null,
        changelog: remoteData.changelog || 'Nueva version disponible',
        mandatory: remoteData.mandatory || false,
        releaseDate: remoteData.releaseDate,
      };
    } catch (error) {
      console.error('[OTA] Error verificando actualizaciones:', error);
      return false;
    }
  },

  async downloadAndInstall(updateInfo, onProgress) {
    if (!Capacitor.isNativePlatform()) {
      throw new Error('Las actualizaciones OTA solo estan disponibles en la app nativa.');
    }

    const { zipUrl, version } = updateInfo || {};
    if (!zipUrl) throw new Error('No hay paquete ZIP disponible. Descarga el APK manualmente.');

    if (onProgress) await onProgress(5);

    const freshCheck = await this.checkForUpdates();
    const versionComparison = freshCheck ? compareVersions(freshCheck.version, version) : null;
    if (!freshCheck || versionComparison === null || versionComparison < 0) {
      throw new Error('La version remota ya no es mayor. Actualizacion cancelada.');
    }

    if (onProgress) await onProgress(15);
    ensureUpdaterPluginAvailable();

    const downloadResult = await CapacitorUpdater.download({ url: zipUrl, version });
    if (!downloadResult?.id) throw new Error('La descarga fallo: no se recibio ID del paquete.');

    if (onProgress) await onProgress(80);
    if (onProgress) await onProgress(100);
    await CapacitorUpdater.set({ id: downloadResult.id });
  },

  getCurrentVersion: getNativeAppVersion,
  isUpdaterPluginAvailable,
};

export default UpdatingService;
