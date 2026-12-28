import { ref, set } from 'firebase/database';
import { database } from './firebase';

const toFiniteNumber = (value) => {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

export const buildDeviceConfiguration = (userConfig = {}) => {
  const pools = Array.isArray(userConfig.pools) ? userConfig.pools : [];
  const activePool = pools.find((pool) => pool.id === userConfig.currentPoolId) || pools[0];
  const poolVolume = toFiniteNumber(activePool?.volume ?? userConfig.poolVolume);
  const alkalinity = toFiniteNumber(activePool?.alkalinity ?? userConfig.alkalinity) ?? 100;
  const pumpFlowRate = toFiniteNumber(userConfig.pumpFlowRate);
  const phTarget = toFiniteNumber(userConfig.phTolerance) ?? 7.4;
  const phRange = toFiniteNumber(userConfig.phToleranceRange) ?? 0.4;
  const chlorineType = userConfig.chlorineType ?? 'sodium-hypochlorite';
  const phMin = phTarget - phRange;
  const phMax = phTarget + phRange;
  const isConfigured = Boolean(userConfig.isConfigured) &&
    poolVolume !== null && poolVolume >= 1000 &&
    pumpFlowRate !== null && pumpFlowRate > 0 && pumpFlowRate <= 20 &&
    alkalinity >= 20 && alkalinity <= 500 &&
    phTarget >= 6.5 && phTarget <= 8.5 &&
    phRange > 0 && phRange <= 1 &&
    phMin >= 6 && phMax <= 9;

  return {
    isConfigured,
    autoDosingEnabled: isConfigured &&
      (userConfig.dosingMode ?? 'automatic') === 'automatic' &&
      chlorineType !== 'chlorine-gas',
    poolVolume: poolVolume ?? 0,
    alkalinity,
    pumpFlowRate: pumpFlowRate ?? 0,
    phTarget,
    phMin,
    phMax,
    phPlusProduct: 'ph_plus',
    phMinusProduct: 'ph_minus',
    updatedAt: Date.now()
  };
};

export const publishDeviceConfiguration = async (deviceId, userConfig) => {
  if (!deviceId) {
    throw new Error('Falta el identificador del ESP32 para sincronizar su configuración.');
  }

  await set(
    ref(database, `devices/${deviceId}/config`),
    buildDeviceConfiguration(userConfig)
  );
};
