import { createContext, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { validatePHValue, validateTolerance, validateToleranceRange, logError, ErrorMessages } from './errorUtils';
import { subscribeToPHData, checkESP32Connection } from './esp32Communication-firebase';
import { collection, doc, getDocs, query, updateDoc, where } from 'firebase/firestore';
import { db } from './firebase';
import { publishDeviceConfiguration } from './deviceConfiguration';
import { useAuth } from './useAuth';

export const PHContext = createContext(null);

const DEFAULT_MANUAL_DOSING_CONFIG = {
    product: 'sodium-hypochlorite',
    minutes: 2,
    seconds: 30,
};

const hasValue = (value) => value !== undefined && value !== null;

const getHistoryHourKey = (date) => [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
    String(date.getHours()).padStart(2, '0'),
].join('-');

const toHistoryEntry = (phValue, date = new Date()) => {
    const hour = date.getHours().toString().padStart(2, '0');
    const minutes = date.getMinutes().toString().padStart(2, '0');
    return {
        hour: `${hour}:${minutes}`,
        hourKey: getHistoryHourKey(date),
        timestamp: date.getTime(),
        value: phValue,
    };
};

const normalizePHHistory = (history) => {
    if (!Array.isArray(history)) {
        return [];
    }

    return history.reduce((entries, entry) => {
        if (entry?.value === undefined || entry?.value === null) {
            return entries;
        }

        const value = Number(entry?.value);
        const timestamp = Number(entry?.timestamp);
        const parsedDate = Number.isFinite(timestamp) && timestamp > 0 ? new Date(timestamp) : null;
        const date = parsedDate && Number.isFinite(parsedDate.getTime()) ? parsedDate : null;
        const hourKey = entry?.hourKey || (date ? getHistoryHourKey(date) : null);
        if (!Number.isFinite(value) || value < 0 || value > 14 || !hourKey) {
            return entries;
        }

        const hour = typeof entry.hour === 'string'
            ? entry.hour
            : date
                ? `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
                : '';
        if (!hour) {
            return entries;
        }

        entries.push({
            hour,
            hourKey,
            timestamp: date?.getTime() ?? 0,
            value,
        });
        return entries;
    }, []).slice(-24);
};

export const PHProvider = ({ children }) => {
    const { user, userConfig, updateUserConfig, loading: authLoading } = useAuth();
    const [registeredDevice, setRegisteredDevice] = useState({
        uid: null,
        deviceId: null,
        resolved: false
    });
    const linkedDeviceIds = Array.isArray(userConfig?.linkedDeviceIds)
        ? userConfig.linkedDeviceIds
        : [];
    const storedDeviceId = typeof window !== 'undefined'
        ? window.localStorage.getItem('esp32_device_id')
        : null;
    const configuredDeviceId = storedDeviceId && linkedDeviceIds.includes(storedDeviceId)
        ? storedDeviceId
        : linkedDeviceIds[0] || null;
    const deviceId = registeredDevice.uid === user?.uid && registeredDevice.resolved
        ? registeredDevice.deviceId
        : configuredDeviceId;

    const [isConfigured, setIsConfigured] = useState(false);
    const [poolVolume, setPoolVolume] = useState(null);
    const [alkalinity, setAlkalinity] = useState(100);
    const [chlorineType, setChlorineType] = useState('sodium-hypochlorite');
    const [acidType, setAcidType] = useState('muriatic');
    const [phTolerance, setPhTolerance] = useState(7.4);
    const [phToleranceRange, setPhToleranceRange] = useState(0.4);
    const [dosingMode, setDosingMode] = useState('automatic');
    const [ph, setPH] = useState(7.4);
    const [phHistory, setPhHistory] = useState([]);
    const phHistoryRef = useRef([]);
    const persistedHistoryKeysRef = useRef(new Set());
    const historyWriteAttemptsRef = useRef(new Map());
    const [historyOwnerUid, setHistoryOwnerUid] = useState(null);
    const [error, setError] = useState(null);
    const [manualDosingConfig, setManualDosingConfig] = useState(DEFAULT_MANUAL_DOSING_CONFIG);
    const [dosingHistory, setDosingHistory] = useState([]);
    const [esp32Connected, setEsp32Connected] = useState(false);
    const [lastDataReceived, setLastDataReceived] = useState(null);
    const [hasConfiguredDevice, setHasConfiguredDevice] = useState(false);
    const [sensorConnected, setSensorConnected] = useState(true);

    useEffect(() => {
        phHistoryRef.current = [];
        persistedHistoryKeysRef.current = new Set();
        historyWriteAttemptsRef.current = new Map();
        setPhHistory([]);
        setHistoryOwnerUid(null);
    }, [user?.uid]);

    useEffect(() => {
        if (authLoading) {
            return;
        }

        const savedHistory = normalizePHHistory(userConfig?.phHistory);
        phHistoryRef.current = savedHistory;
        persistedHistoryKeysRef.current = new Set(savedHistory.map((entry) => entry.hourKey));
        historyWriteAttemptsRef.current = new Map();
        setPhHistory(savedHistory);
        setHistoryOwnerUid(user?.uid || null);
    }, [authLoading, user?.uid, userConfig?.phHistory]);

    useEffect(() => {
        if (userConfig) {
            if (hasValue(userConfig.poolVolume)) setPoolVolume(userConfig.poolVolume);
            if (hasValue(userConfig.alkalinity)) setAlkalinity(userConfig.alkalinity);
            if (hasValue(userConfig.chlorineType)) setChlorineType(userConfig.chlorineType);
            if (hasValue(userConfig.acidType)) setAcidType(userConfig.acidType);

            const resolvedTolerance = hasValue(userConfig.phTolerance)
                ? userConfig.phTolerance
                : userConfig.phMin;
            if (hasValue(resolvedTolerance)) setPhTolerance(resolvedTolerance);

            const resolvedToleranceRange = hasValue(userConfig.phToleranceRange)
                ? userConfig.phToleranceRange
                : hasValue(userConfig.phMax) && hasValue(userConfig.phMin)
                    ? userConfig.phMax - userConfig.phMin
                    : null;
            if (hasValue(resolvedToleranceRange)) setPhToleranceRange(resolvedToleranceRange);

            if (hasValue(userConfig.dosingMode)) setDosingMode(userConfig.dosingMode);

            if (userConfig.lastManualDosingConfig) {
                const savedConfig = userConfig.lastManualDosingConfig;
                setManualDosingConfig({
                    product: savedConfig.product ?? DEFAULT_MANUAL_DOSING_CONFIG.product,
                    minutes: savedConfig.minutes ?? DEFAULT_MANUAL_DOSING_CONFIG.minutes,
                    seconds: savedConfig.seconds ?? DEFAULT_MANUAL_DOSING_CONFIG.seconds,
                });
            }

            const hasBasicConfig = Boolean(userConfig.poolVolume) && (hasValue(userConfig.phTolerance) || hasValue(userConfig.phMin));
            setIsConfigured(Boolean(userConfig.isConfigured) || hasBasicConfig);
            return;
        }

        if (!user?.uid) {
            return;
        }

        try {
            const localConfig = JSON.parse(localStorage.getItem('poolConfig') || '{}');
            if (Object.keys(localConfig).length === 0) {
                setIsConfigured(false);
                return;
            }

            if (hasValue(localConfig.poolVolume)) setPoolVolume(localConfig.poolVolume);
            if (hasValue(localConfig.alkalinity)) setAlkalinity(localConfig.alkalinity);
            if (hasValue(localConfig.chlorineType)) setChlorineType(localConfig.chlorineType);
            if (hasValue(localConfig.acidType)) setAcidType(localConfig.acidType);

            const resolvedTolerance = hasValue(localConfig.phTolerance)
                ? localConfig.phTolerance
                : localConfig.phMin;
            if (hasValue(resolvedTolerance)) setPhTolerance(resolvedTolerance);

            const resolvedToleranceRange = hasValue(localConfig.phToleranceRange)
                ? localConfig.phToleranceRange
                : hasValue(localConfig.phMax) && hasValue(localConfig.phMin)
                    ? localConfig.phMax - localConfig.phMin
                    : null;
            if (hasValue(resolvedToleranceRange)) setPhToleranceRange(resolvedToleranceRange);

            if (hasValue(localConfig.dosingMode)) setDosingMode(localConfig.dosingMode);

            const hasBasicConfig = Boolean(localConfig.poolVolume) && (hasValue(localConfig.phTolerance) || hasValue(localConfig.phMin));
            setIsConfigured(Boolean(localConfig.isConfigured) || hasBasicConfig);
        } catch {
            setIsConfigured(false);
        }
    }, [user?.uid, userConfig]);

    useEffect(() => {
        if (!user) {
            setIsConfigured(false);
            return;
        }

        if (!userConfig) {
            try {
                const localConfig = JSON.parse(localStorage.getItem('poolConfig') || '{}');
                if (Object.keys(localConfig).length === 0) {
                    setIsConfigured(false);
                }
            } catch {
                setIsConfigured(false);
            }
        }
    }, [user?.uid, userConfig, user]);

    useEffect(() => {
        const loadDeviceState = async () => {
            if (!user?.uid) {
                setHasConfiguredDevice(false);
                setRegisteredDevice({ uid: null, deviceId: null, resolved: false });
                return;
            }

            setHasConfiguredDevice(false);
            const linkedDeviceIds = Array.isArray(userConfig?.linkedDeviceIds) ? userConfig.linkedDeviceIds : [];
            if (linkedDeviceIds.length > 0) {
                const storedDeviceId = window.localStorage.getItem('esp32_device_id');
                const deviceId = linkedDeviceIds.includes(storedDeviceId)
                    ? storedDeviceId
                    : linkedDeviceIds[0];
                setRegisteredDevice({ uid: user.uid, deviceId, resolved: true });
                setHasConfiguredDevice(true);
                return;
            }

            try {
                const [linkedByArrayResult, linkedLegacyResult] = await Promise.allSettled([
                    getDocs(query(collection(db, 'devices'), where('userIds', 'array-contains', user.uid))),
                    getDocs(query(collection(db, 'devices'), where('userId', '==', user.uid))),
                ]);

                const deviceIds = new Set();
                if (linkedByArrayResult.status === 'fulfilled') {
                    linkedByArrayResult.value.forEach((device) => deviceIds.add(device.id));
                }
                if (linkedLegacyResult.status === 'fulfilled') {
                    linkedLegacyResult.value.forEach((device) => deviceIds.add(device.id));
                }

                const storedDeviceId = window.localStorage.getItem('esp32_device_id');
                const deviceId = deviceIds.has(storedDeviceId)
                    ? storedDeviceId
                    : deviceIds.values().next().value || null;
                setRegisteredDevice({ uid: user.uid, deviceId, resolved: true });
                setHasConfiguredDevice(Boolean(deviceId));
            } catch {
                setRegisteredDevice({ uid: user.uid, deviceId: null, resolved: true });
                setHasConfiguredDevice(false);
            }
        };

        loadDeviceState();
    }, [user?.uid, userConfig?.linkedDeviceIds]);

    useEffect(() => {
        const handleDeviceStateUpdate = (event) => {
            const { hasDevice, deviceId, uid } = event?.detail || {};
            if (uid && uid !== user?.uid) {
                return;
            }

            setHasConfiguredDevice(Boolean(hasDevice));
            setRegisteredDevice({
                uid: user?.uid || null,
                deviceId: hasDevice ? deviceId || null : null,
                resolved: true
            });
        };

        window.addEventListener('device-registration:updated', handleDeviceStateUpdate);
        return () => window.removeEventListener('device-registration:updated', handleDeviceStateUpdate);
    }, [user?.uid]);

    const openDeviceRegistrationModal = useCallback(() => {
        window.dispatchEvent(new CustomEvent('device-registration:open'));
    }, []);

    const ensureDeviceConfigured = useCallback(
        (featureName = 'esta funcion') => {
            if (hasConfiguredDevice) {
                return true;
            }

            setError({
                type: 'warning',
                message: `Primero registra tu ESP32 para usar ${featureName}.`,
            });
            openDeviceRegistrationModal();
            return false;
        },
        [hasConfiguredDevice, openDeviceRegistrationModal]
    );

    const saveConfigToFirebase = useCallback(
        async (configUpdate) => {
            if (!user) return;

            try {
                await updateUserConfig(configUpdate);
                const mergedConfig = { ...userConfig, ...configUpdate };
                const deviceIds = [...new Set([
                    deviceId,
                    ...(Array.isArray(mergedConfig.linkedDeviceIds) ? mergedConfig.linkedDeviceIds : [])
                ].filter(Boolean))];
                await Promise.all(deviceIds.map((linkedDeviceId) =>
                    publishDeviceConfiguration(linkedDeviceId, mergedConfig)
                ));
            } catch (error) {
                logError('DEVICE_CONFIG_SYNC_ERROR', error.message, configUpdate);
                try {
                    const currentConfig = JSON.parse(localStorage.getItem('poolConfig') || '{}');
                    localStorage.setItem('poolConfig', JSON.stringify({ ...currentConfig, ...configUpdate }));
                } catch (localError) {
                    logError('CONFIG_SAVE_ERROR', localError.message, configUpdate);
                }
                setError({
                    type: 'warning',
                    message: 'La configuracion no se pudo sincronizar por completo con Firebase y el ESP32.'
                });
            }
        },
        [deviceId, updateUserConfig, user, userConfig]
    );

    const updatePhHistory = useCallback((nextPhValue) => {
        if (!user?.uid || historyOwnerUid !== user.uid) {
            return;
        }

        const entry = toHistoryEntry(nextPhValue);
        const previous = phHistoryRef.current;
        const existingIndex = previous.findIndex((item) => item.hourKey === entry.hourKey);
        const nextHistory = existingIndex === -1
            ? [...previous, entry].slice(-24)
            : previous.map((item, index) => index === existingIndex ? entry : item);

        phHistoryRef.current = nextHistory;
        setPhHistory(nextHistory);

        if (persistedHistoryKeysRef.current.has(entry.hourKey)) {
            return;
        }

        const now = Date.now();
        const lastAttemptAt = historyWriteAttemptsRef.current.get(entry.hourKey) || 0;
        if (now - lastAttemptAt < 60000) {
            return;
        }

        historyWriteAttemptsRef.current.set(entry.hourKey, now);
        updateDoc(doc(db, 'users', user.uid), {
            phHistory: nextHistory,
            updatedAt: new Date(),
        }).then(() => {
            persistedHistoryKeysRef.current.add(entry.hourKey);
        }).catch((historyError) => {
            console.error('[PHContext] Error guardando historial de pH:', historyError);
            setError({
                type: 'error',
                message: 'No se pudo guardar el historial de pH. Se reintentará con una próxima lectura.',
            });
        });
    }, [historyOwnerUid, user?.uid]);

    const safePHSet = useCallback(
        (value, options = {}) => {
            const { trackHistory = true } = options;
            try {
                const validatedValue = validatePHValue(value);
                setPH((previous) => (previous === validatedValue ? previous : validatedValue));
                if (trackHistory) {
                    updatePhHistory(validatedValue);
                }
                setError(null);
                return true;
            } catch (err) {
                logError('PH_VALIDATION_ERROR', err.message, { value });
                setError({ type: 'error', message: err.message });
                return false;
            }
        },
        [updatePhHistory]
    );

    const safePoolVolumeSet = useCallback(
        async (value) => {
            setPoolVolume(value);
            await saveConfigToFirebase({ poolVolume: value });
        },
        [saveConfigToFirebase]
    );

    const safeSetIsConfigured = useCallback(
        async (value) => {
            setIsConfigured(value);
            await saveConfigToFirebase({ isConfigured: value });
        },
        [saveConfigToFirebase]
    );

    const safeToleranceSet = useCallback(
        async (value) => {
            try {
                const validatedValue = Number.parseFloat(value);
                if (!Number.isFinite(validatedValue)) {
                    throw new Error(ErrorMessages.INVALID_INPUT);
                }

                validateToleranceRange(validatedValue, phToleranceRange);
                setPhTolerance(validatedValue);
                await saveConfigToFirebase({ phTolerance: validatedValue });
                setError(null);
            } catch (err) {
                logError('TOLERANCE_VALIDATION_ERROR', err.message, { value });
                setError({ type: 'error', message: err.message });
            }
        },
        [phToleranceRange, saveConfigToFirebase]
    );

    const safeToleranceRangeSet = useCallback(
        async (value) => {
            try {
                const validatedValue = validateTolerance(value);
                validateToleranceRange(phTolerance, validatedValue);
                setPhToleranceRange(validatedValue);
                await saveConfigToFirebase({ phToleranceRange: validatedValue });
                setError(null);
            } catch (err) {
                logError('TOLERANCE_RANGE_VALIDATION_ERROR', err.message, { value });
                setError({ type: 'error', message: err.message });
            }
        },
        [phTolerance, saveConfigToFirebase]
    );

    const safeDosingModeSet = useCallback(
        async (value) => {
            setDosingMode(value);
            await saveConfigToFirebase({ dosingMode: value });
        },
        [saveConfigToFirebase]
    );

    const checkConnection = useCallback(async () => {
        if (!user?.uid) return false;

        try {
            const isConnected = await checkESP32Connection(user.uid, deviceId);
            setEsp32Connected(isConnected);
            return isConnected;
        } catch {
            setEsp32Connected(false);
            return false;
        }
    }, [deviceId, user?.uid]);

    const handleDataReceived = useCallback(
        (phData) => {
            console.log('[PHContext] handleDataReceived called with:', phData);
            try {
                if (!phData) {
                    console.warn('[PHContext] No phData received');
                    return;
                }

                // ESP32 is online (heartbeat received)
                if (phData.timestamp !== null && phData.timestamp !== undefined) {
                    const receivedAt = phData.timestamp instanceof Date
                        ? phData.timestamp
                        : new Date(phData.timestamp);
                    if (Number.isFinite(receivedAt.getTime())) {
                        setLastDataReceived(receivedAt);
                    }
                }
                setEsp32Connected(Boolean(phData.isRecent));
                console.log('[PHContext] ESP32 connected:', phData.isRecent, 'Sensor connected:', !phData.sensorDisconnected);

                // Check if sensor is disconnected
                if (
                    phData.sensorDisconnected ||
                    phData.ph === null ||
                    phData.ph === undefined ||
                    !Number.isFinite(Number(phData.ph))
                ) {
                    console.log('[PHContext] Sensor disconnected or invalid pH');
                    setSensorConnected(false);
                    // Don't update pH value, keep showing last valid reading or default
                    return;
                }

                console.log('[PHContext] Updating pH to:', phData.ph);
                setSensorConnected(true);
                const safePh = Number(phData.ph);
                const wasUpdated = safePHSet(safePh, { trackHistory: false });
                if (!wasUpdated) {
                    console.warn('[PHContext] pH update failed validation');
                    return;
                }

                updatePhHistory(safePh);
                console.log('[PHContext] pH updated successfully');
            } catch (receivedError) {
                console.error('[PHContext] Error in handleDataReceived:', receivedError);
                logError('ESP32_DATA_ERROR', receivedError.message, phData);
            }
        },
        [safePHSet, updatePhHistory]
    );

    useEffect(() => {
        if (!user?.uid || authLoading || historyOwnerUid !== user.uid) {
            return undefined;
        }

        setLastDataReceived(null);
        setEsp32Connected(false);
        const unsubscribe = subscribeToPHData(user.uid, handleDataReceived, deviceId);
        checkConnection();

        // Chequear conexión cada 20 segundos
        const connectionCheckInterval = setInterval(() => {
            checkConnection();
        }, 20000);

        return () => {
            unsubscribe();
            clearInterval(connectionCheckInterval);
        };
    }, [authLoading, checkConnection, deviceId, handleDataReceived, historyOwnerUid, user?.uid]);

    const contextValue = useMemo(
        () => ({
            isConfigured,
            setIsConfigured: safeSetIsConfigured,
            poolVolume,
            setPoolVolume: safePoolVolumeSet,
            alkalinity,
            setAlkalinity,
            chlorineType,
            setChlorineType,
            acidType,
            setAcidType,
            esp32Connected,
            setEsp32Connected,
            sensorConnected,
            setSensorConnected,
            lastDataReceived,
            setLastDataReceived,
            deviceId,
            ph,
            setPH: safePHSet,
            phTolerance,
            setPhTolerance: safeToleranceSet,
            phToleranceRange,
            setPhToleranceRange: safeToleranceRangeSet,
            phHistory,
            error,
            setError,
            dosingMode,
            setDosingMode: safeDosingModeSet,
            manualDosingConfig,
            setManualDosingConfig,
            dosingHistory,
            setDosingHistory,
            checkConnection,
            saveConfigToFirebase,
            hasConfiguredDevice,
            ensureDeviceConfigured,
            openDeviceRegistrationModal,
            user,
            userConfig,
        }),
        [
            acidType,
            alkalinity,
            checkConnection,
            chlorineType,
            dosingHistory,
            deviceId,
            dosingMode,
            ensureDeviceConfigured,
            error,
            esp32Connected,
            sensorConnected,
            hasConfiguredDevice,
            isConfigured,
            lastDataReceived,
            manualDosingConfig,
            openDeviceRegistrationModal,
            ph,
            phHistory,
            phTolerance,
            phToleranceRange,
            poolVolume,
            safeDosingModeSet,
            safePHSet,
            safePoolVolumeSet,
            safeSetIsConfigured,
            safeToleranceRangeSet,
            safeToleranceSet,
            saveConfigToFirebase,
            user,
            userConfig,
        ]
    );

    return <PHContext.Provider value={contextValue}>{children}</PHContext.Provider>;
};

export default PHContext;
