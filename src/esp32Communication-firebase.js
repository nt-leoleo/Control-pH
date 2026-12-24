import { ref, onValue, off, get, push, set } from 'firebase/database';
import { database } from './firebase';
import { createSensorFreshnessTracker } from './sharedSensorDataFreshness';

export const ESP32_CONFIG = {
    CLOUD_FUNCTIONS_BASE: 'https://us-central1-control-ph-82951.cloudfunctions.net',
    MANUAL_DOSING_ENDPOINT: '/sendManualDosingCommand',
    FORCE_CHECK_ENDPOINT: '/forceCheck',
    TIMEOUT: 10000,
    MIN_PH: 0,
    MAX_PH: 14,
    MIN_VOLTAGE: 0,
    MAX_VOLTAGE: 5,
    MAX_DATA_AGE: 120000,
};

const PRODUCT_MAP = {
    'sodium-hypochlorite': 'ph_plus',
    'calcium-hypochlorite': 'ph_plus',
    muriatic: 'ph_minus',
    bisulfate: 'ph_minus',
    'chlorine-gas': 'ph_minus',
    ph_plus: 'ph_plus',
    ph_minus: 'ph_minus',
};

const toFiniteNumber = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
};

const resolvePHValue = (data) => {
    const direct = toFiniteNumber(data?.ph);
    if (direct !== null) return direct;
    return toFiniteNumber(data?.currentPH);
};

const resolveTimestampMs = (data) => {
    const timestamp = toFiniteNumber(data?.lastUpdate ?? data?.timestamp);
    if (timestamp !== null && timestamp > 0) return timestamp;
    return Date.now();
};

const buildProcessedSensorData = (data, overrides = {}) => {
    const timestampMs = overrides.timestampMs !== undefined
        ? overrides.timestampMs
        : resolveTimestampMs(data);
    const dataAgeMs = timestampMs === null
        ? ESP32_CONFIG.MAX_DATA_AGE + 1
        : Math.max(0, Date.now() - timestampMs);
    const isRecent = overrides.isRecent ?? dataAgeMs < ESP32_CONFIG.MAX_DATA_AGE;
    const voltage = toFiniteNumber(data?.voltage) ?? 0;
    const wifiRSSI = toFiniteNumber(data?.wifiRSSI) ?? -50;
    const uptime = toFiniteNumber(data?.uptime) ?? 0;

    // Check if sensor is explicitly marked as disconnected
    const sensorConnected = data?.sensorConnected !== false;
    const phValue = resolvePHValue(data);
    
    // If sensor is disconnected but ESP32 is online (heartbeat)
    if (!sensorConnected || phValue === null || phValue < ESP32_CONFIG.MIN_PH || phValue > ESP32_CONFIG.MAX_PH) {
        return {
            ph: null,
            voltage,
            wifi_rssi: wifiRSSI,
            uptime,
            timestamp: timestampMs === null ? null : new Date(timestampMs),
            device_id: data?.deviceId || 'esp32-firebase',
            location: 'piscina_principal',
            source: 'firebase-realtime',
            isRecent,
            dataAge: Math.round(dataAgeMs / 1000),
            sensorDisconnected: true,
            lastUpdate: timestampMs === null ? null : new Date(timestampMs).toLocaleString(),
            connectionQuality: getConnectionQuality(wifiRSSI),
            systemHealth: { status: 'warning', label: 'Sensor desconectado', issues: ['Sensor de pH no conectado'] },
        };
    }

    return {
        ph: phValue,
        voltage,
        wifi_rssi: wifiRSSI,
        uptime,
        timestamp: timestampMs === null ? null : new Date(timestampMs),
        device_id: data?.deviceId || 'esp32-firebase',
        location: 'piscina_principal',
        source: 'firebase-realtime',
        isRecent,
        dataAge: Math.round(dataAgeMs / 1000),
        sensorDisconnected: false,
        phStatus: getPHStatus(phValue),
        lastUpdate: timestampMs === null ? null : new Date(timestampMs).toLocaleString(),
        connectionQuality: getConnectionQuality(wifiRSSI),
        systemHealth: getSystemHealth(isRecent, phValue, voltage),
    };
};

const sharedDeviceFreshness = createSensorFreshnessTracker(ESP32_CONFIG.MAX_DATA_AGE);

const processSharedDeviceData = (deviceId, data, isInitialSnapshot) => {
    const sourceTimestamp = data?.timestamp ?? data?.uptime ?? null;
    const { lastSeenAt, isRecent } = sharedDeviceFreshness.observe(
        deviceId,
        sourceTimestamp,
        isInitialSnapshot
    );

    return buildProcessedSensorData(
        { ...data, deviceId },
        { timestampMs: lastSeenAt, isRecent }
    );
};

export const getPHDataFromFirebase = async (userId, deviceId = null) => {
    try {
        if (!userId && !deviceId) {
            return null;
        }

        const dataPath = deviceId
            ? `sharedSensorData/${deviceId}`
            : `users/${userId}/sensorData`;
        const sensorDataRef = ref(database, dataPath);
        const snapshot = await get(sensorDataRef);
        if (!snapshot.exists()) {
            return null;
        }

        return deviceId
            ? processSharedDeviceData(deviceId, snapshot.val(), true)
            : buildProcessedSensorData(snapshot.val());
    } catch (error) {
        console.error('Error leyendo datos de Firebase:', error);
        return null;
    }
};

export const subscribeToPHData = (userId, callback, deviceId = null) => {
    if (!userId && !deviceId) {
        console.warn('[subscribeToPHData] No userId or deviceId provided');
        return () => {};
    }

    const sharedDataPath = deviceId ? `sharedSensorData/${deviceId}` : null;
    const userDataPath = userId ? `users/${userId}/sensorData` : null;
    const dataPath = sharedDataPath || userDataPath;
    console.log('[subscribeToPHData] Subscribing to:', dataPath);
    const sensorDataRef = ref(database, dataPath);
    const fallbackSensorDataRef = sharedDataPath && userDataPath
        ? ref(database, userDataPath)
        : null;
    let lastRecentArrivalAt = 0;
    const deliver = (processedData) => {
        const receivedAt = Date.now();
        if (processedData.isRecent) {
            lastRecentArrivalAt = receivedAt;
        } else if (receivedAt - lastRecentArrivalAt < ESP32_CONFIG.MAX_DATA_AGE) {
            return;
        }
        callback(processedData);
    };
    let isInitialSnapshot = true;
    const unsubscribe = onValue(
        sensorDataRef,
        (snapshot) => {
            const isFirstSnapshot = isInitialSnapshot;
            isInitialSnapshot = false;
            console.log('[subscribeToPHData] Snapshot received, exists:', snapshot.exists());
            if (!snapshot.exists()) {
                console.warn('[subscribeToPHData] No data in snapshot');
                return;
            }

            const rawData = snapshot.val();
            console.log('[subscribeToPHData] Raw data:', rawData);
            
            const processedData = deviceId
                ? processSharedDeviceData(deviceId, rawData, isFirstSnapshot)
                : buildProcessedSensorData(rawData);
            console.log('[subscribeToPHData] Processed data:', processedData);
            
            // Always call callback, even if sensor is disconnected (processedData will have sensorDisconnected flag)
            if (processedData) {
                deliver(processedData);
            } else {
                console.warn('[subscribeToPHData] processedData is null/undefined');
            }
        },
        (error) => {
            console.error('[subscribeToPHData] Error en suscripcion de sensorData:', error);
        }
    );
    const unsubscribeFallback = fallbackSensorDataRef
        ? onValue(
            fallbackSensorDataRef,
            (snapshot) => {
                if (!snapshot.exists()) {
                    return;
                }

                deliver(buildProcessedSensorData(snapshot.val()));
            },
            (error) => {
                console.error('[subscribeToPHData] Error en suscripcion de respaldo:', error);
            }
        )
        : null;

    return () => {
        console.log('[subscribeToPHData] Unsubscribing');
        unsubscribe();
        off(sensorDataRef);
        if (unsubscribeFallback && fallbackSensorDataRef) {
            unsubscribeFallback();
            off(fallbackSensorDataRef);
        }
    };
};

export const checkESP32Connection = async (userId, deviceId = null) => {
    try {
        if (deviceId) {
            if (sharedDeviceFreshness.isRecent(deviceId)) {
                return true;
            }
        }

        const data = await getPHDataFromFirebase(userId);
        return data !== null && data.isRecent;
    } catch (error) {
        console.error('Error verificando conexion ESP32:', error);
        return false;
    }
};

export const sendManualDosingCommand = async (userId, product, durationSeconds) => {
    try {
        const mappedProduct = PRODUCT_MAP[product];
        if (!mappedProduct) {
            throw new Error('Producto invalido');
        }

        const normalizedDuration = Number(durationSeconds);
        if (!Number.isFinite(normalizedDuration) || normalizedDuration < 1 || normalizedDuration > 3600) {
            throw new Error('Duracion debe estar entre 1 y 3600 segundos');
        }

        const url = `${ESP32_CONFIG.CLOUD_FUNCTIONS_BASE}${ESP32_CONFIG.MANUAL_DOSING_ENDPOINT}`;
        const response = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
            },
            body: JSON.stringify({
                userId,
                product: mappedProduct,
                duration: normalizedDuration,
            }),
            signal: AbortSignal.timeout(ESP32_CONFIG.TIMEOUT),
        });

        if (!response.ok) {
            const errorData = await response.json().catch(() => ({}));
            throw new Error(errorData.error || `HTTP ${response.status}`);
        }

        const result = await response.json();
        return {
            success: true,
            message: result.message || 'Comando enviado',
            timestamp: result.timestamp || Date.now(),
            method: 'cloud-functions',
            product: mappedProduct,
            duration: normalizedDuration,
        };
    } catch (error) {
        return {
            success: false,
            message: error.message,
            timestamp: Date.now(),
            method: 'failed',
        };
    }
};

export const sendRealDosingCommand = async (product, durationSeconds, userId) => {
    if (!userId) {
        return {
            success: false,
            message: 'userId es requerido',
            timestamp: Date.now(),
        };
    }

    return sendManualDosingCommand(userId, product, durationSeconds);
};

export const getSystemStatus = async (userId) => {
    try {
        const statusRef = ref(database, `users/${userId}/systemStatus`);
        const snapshot = await get(statusRef);
        if (!snapshot.exists()) {
            return null;
        }

        return snapshot.val();
    } catch (error) {
        console.error('Error obteniendo systemStatus:', error);
        return null;
    }
};

export const subscribeToSystemStatus = (userId, callback) => {
    if (!userId) {
        return () => {};
    }

    const statusRef = ref(database, `users/${userId}/systemStatus`);
    const unsubscribe = onValue(
        statusRef,
        (snapshot) => {
            if (snapshot.exists()) {
                callback(snapshot.val());
            }
        },
        (error) => {
            console.error('Error en suscripcion systemStatus:', error);
        }
    );

    return () => {
        unsubscribe();
        off(statusRef);
    };
};

function getPHStatus(ph) {
    if (ph < 6.5) {
        return {
            status: 'acidic',
            label: 'Acido',
            description: 'pH bajo - necesita subir',
            color: '#FF5722',
        };
    }

    if (ph > 7.5) {
        return {
            status: 'basic',
            label: 'Basico',
            description: 'pH alto - necesita bajar',
            color: '#9C27B0',
        };
    }

    return {
        status: 'neutral',
        label: 'Neutro',
        description: 'pH ideal para piscina',
        color: '#4CAF50',
    };
}

function getConnectionQuality(rssi) {
    if (rssi >= -50) return { quality: 'excellent', label: 'Excelente' };
    if (rssi >= -60) return { quality: 'good', label: 'Buena' };
    if (rssi >= -70) return { quality: 'fair', label: 'Regular' };
    return { quality: 'poor', label: 'Pobre' };
}

function getSystemHealth(isRecent, ph, voltage) {
    const issues = [];

    if (!isRecent) issues.push('Datos obsoletos');
    if (ph < ESP32_CONFIG.MIN_PH || ph > ESP32_CONFIG.MAX_PH) {
        issues.push('pH fuera de rango seguro');
    }
    if (voltage < 0.1 || voltage > 4.0) issues.push('Voltaje anomalo');

    if (issues.length === 0) {
        return { status: 'healthy', label: 'Saludable', issues: [] };
    }

    return { status: 'warning', label: 'Advertencia', issues };
}

export const formatPHValue = (ph) => {
    if (typeof ph !== 'number' || Number.isNaN(ph)) return '--';
    return ph.toFixed(2);
};

export const formatVoltage = (voltage) => {
    if (typeof voltage !== 'number' || Number.isNaN(voltage)) return '--';
    return `${voltage.toFixed(3)}V`;
};

export const formatUptime = (seconds) => {
    if (typeof seconds !== 'number' || Number.isNaN(seconds)) return '--';

    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const secs = seconds % 60;

    if (hours > 0) return `${hours}h ${minutes}m ${secs}s`;
    if (minutes > 0) return `${minutes}m ${secs}s`;
    return `${secs}s`;
};

export const isDataRecent = (timestamp, maxAge = ESP32_CONFIG.MAX_DATA_AGE) => {
    const now = Date.now();
    const dataTime = new Date(timestamp).getTime();
    return now - dataTime < maxAge;
};

export { ESP32_CONFIG as config };

export const getPHDataFromESP32 = async (userId, deviceId = null) => {
    return getPHDataFromFirebase(userId, deviceId);
};

export const useESP32Connection = (userId, onDataReceived, onConnectionChange, deviceId = null) => {
    let unsubscribe = null;

    const startConnection = () => {
        unsubscribe = subscribeToPHData(userId, (data) => {
            onDataReceived(data);
            onConnectionChange(data.isRecent);
        }, deviceId);
    };

    const stopConnection = () => {
        if (unsubscribe) {
            unsubscribe();
            unsubscribe = null;
        }
    };

    const getStatus = () => ({
        running: unsubscribe !== null,
        interval: false,
        config: ESP32_CONFIG,
    });

    return { startConnection, stopConnection, getStatus };
};

export const sendDosingCommandToFirebase = async (
    userId,
    product,
    durationSeconds,
    maxDurationSeconds = 300
) => {
    try {
        if (!userId) {
            throw new Error('userId es requerido');
        }

        const mappedProduct = PRODUCT_MAP[product];
        if (!mappedProduct) {
            throw new Error('Producto no reconocido');
        }

        const normalizedDuration = Number(durationSeconds);
        const safeMaxDuration = Math.max(1, Math.min(3600, Number(maxDurationSeconds) || 300));
        if (!Number.isFinite(normalizedDuration) || normalizedDuration < 1 || normalizedDuration > safeMaxDuration) {
            throw new Error(`Duracion debe estar entre 1 y ${safeMaxDuration} segundos`);
        }

        const commandsRef = ref(database, `users/${userId}/commands`);
        const newCommandRef = push(commandsRef);

        const commandData = {
            product: mappedProduct,
            duration: normalizedDuration,
            status: 'pending',
            createdAt: Date.now(),
            timestamp: Date.now(),
        };

        await set(newCommandRef, commandData);

        return {
            success: true,
            commandId: newCommandRef.key,
            product: mappedProduct,
            duration: normalizedDuration,
            message: 'Comando enviado a Firebase. Arduino lo ejecutara en breve.',
        };
    } catch (error) {
        return {
            success: false,
            error: error.message,
            message: `Error enviando comando a Firebase: ${error.message}`,
        };
    }
};

export const sendEmergencyStopCommand = async (userId) => {
    try {
        if (!userId) {
            throw new Error('userId es requerido');
        }

        const commandId = '!emergency_stop';
        const emergencyRef = ref(database, `users/${userId}/commands/${commandId}`);

        const commandData = {
            product: 'emergency_stop',
            duration: 0,
            status: 'pending',
            priority: 'critical',
            source: 'web-app',
            createdAt: Date.now(),
            timestamp: Date.now(),
        };

        await set(emergencyRef, commandData);

        return {
            success: true,
            commandId,
            product: 'emergency_stop',
            message: 'Parada de emergencia enviada al ESP32',
        };
    } catch (error) {
        return {
            success: false,
            error: error.message,
            message: 'No se pudo enviar la parada de emergencia',
        };
    }
};

export const sendWifiResetCommand = async (userId) => {
    try {
        if (!userId) {
            throw new Error('userId es requerido');
        }

        const commandId = '!wifi_reset';
        const wifiResetRef = ref(database, `users/${userId}/commands/${commandId}`);

        const commandData = {
            product: 'wifi_reset',
            duration: 0,
            status: 'pending',
            priority: 'high',
            source: 'web-app',
            createdAt: Date.now(),
            timestamp: Date.now(),
        };

        await set(wifiResetRef, commandData);

        return {
            success: true,
            commandId,
            product: 'wifi_reset',
            message: 'Comando de reinicio WiFi enviado al ESP32',
        };
    } catch (error) {
        return {
            success: false,
            error: error.message,
            message: 'No se pudo enviar el reinicio de WiFi',
        };
    }
};

export const waitForCommandConfirmation = async (userId, commandId, maxWaitTime = 60000) => {
    try {
        const commandRef = ref(database, `users/${userId}/commands/${commandId}`);
        const startTime = Date.now();

        return await new Promise((resolve) => {
            let settled = false;
            let timeoutId = null;

            const finish = (value, unsubscribe) => {
                if (settled) return;
                settled = true;
                if (timeoutId) {
                    clearTimeout(timeoutId);
                }
                unsubscribe();
                resolve(value);
            };

            const unsubscribe = onValue(commandRef, (snapshot) => {
                if (!snapshot.exists()) {
                    finish(false, unsubscribe);
                    return;
                }

                const command = snapshot.val();
                const elapsed = Date.now() - startTime;

                if (command.status === 'completed') {
                    finish(true, unsubscribe);
                    return;
                }

                if (command.status === 'failed') {
                    finish(false, unsubscribe);
                    return;
                }

                if (elapsed > maxWaitTime) {
                    finish(false, unsubscribe);
                }
            });

            timeoutId = setTimeout(() => {
                finish(false, unsubscribe);
            }, maxWaitTime + 1000);
        });
    } catch (error) {
        console.error('Error esperando confirmacion de comando:', error);
        return false;
    }
};
