import { useState, useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { DEVICE_ID_REGEX, normalizeDeviceId } from './deviceLinking';
import './DeviceSetup.css';

const DEVICE_API_URL = 'http://192.168.4.1';

const fetchWithTimeout = async (url, options = {}, timeoutMs = 15000) => {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timeoutId);
  }
};

const requestDeviceApi = async (path, options = {}, timeoutMs = 15000) => {
  const url = `${DEVICE_API_URL}${path}`;

  if (!Capacitor.isNativePlatform()) {
    return fetchWithTimeout(url, options, timeoutMs);
  }

  const response = await CapacitorHttp.request({
    url,
    method: options.method || 'GET',
    headers: options.headers,
    data: options.body,
    connectTimeout: timeoutMs,
    readTimeout: timeoutMs,
    responseType: 'json'
  });

  return {
    ok: response.status >= 200 && response.status < 300,
    status: response.status,
    json: async () => response.data
  };
};

export default function DeviceSetup() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  
  const [step, setStep] = useState(1);
  const [networks, setNetworks] = useState([]);
  const [selectedSsid, setSelectedSsid] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [isConnecting, setIsConnecting] = useState(false);
  const [error, setError] = useState('');
  const [deviceId, setDeviceId] = useState('');
  const [useManual, setUseManual] = useState(false);

  // Obtener deviceId del QR si viene en la URL
  useEffect(() => {
    const id = searchParams.get('deviceId');
    if (id) {
      setDeviceId(id);
    }
  }, [searchParams]);

  useEffect(() => {
    if (step !== 4) return undefined;

    const timeoutId = setTimeout(() => setStep(5), 35000);
    return () => clearTimeout(timeoutId);
  }, [step]);

  // Read the hardware ID from the ESP32 before asking it to scan nearby networks.
  const scanNetworks = async () => {
    setIsScanning(true);
    setError('');
    setNetworks([]);

    try {
      const statusResponse = await requestDeviceApi('/status');
      if (!statusResponse.ok) {
        throw new Error(`Error del servidor: ${statusResponse.status}`);
      }

      const status = await statusResponse.json();
      const detectedId = normalizeDeviceId(status?.deviceId || '');
      if (!detectedId || !DEVICE_ID_REGEX.test(detectedId)) {
        throw new Error('El ESP32 no devolvió un identificador válido.');
      }
      setDeviceId(detectedId);

      const response = await requestDeviceApi('/wifi/scan');

      if (response.ok) {
        const data = await response.json();
        if (data && data.length > 0) {
          setNetworks(data);
          setStep(2);
        } else {
          setError('No se encontraron redes WiFi. Intenta escanear nuevamente.');
        }
      } else {
        throw new Error(`Error del servidor: ${response.status}`);
      }
    } catch (err) {
      let errorMsg = '';
      if (err.name === 'AbortError') {
        errorMsg = 'Tiempo agotado. Conecta el teléfono a "CONFIGURAR WIFI" del ESP32 y vuelve a intentarlo.';
      } else if (err.message.includes('Failed to fetch')) {
        errorMsg = 'No se pudo conectar al ESP32. Verifica que estés conectado a "CONFIGURAR WIFI".';
      } else {
        errorMsg = `Error: ${err.message}`;
      }
      setError(errorMsg);
    } finally {
      setIsScanning(false);
    }
  };

  // Send credentials to the local AP; the ESP32 then tests the router connection.
  const configureWiFi = async () => {
    const ssid = selectedSsid.trim();
    if (!ssid) {
      setError('Por favor, selecciona o ingresa el nombre de tu red WiFi');
      return;
    }

    setIsConnecting(true);
    setError('');

    try {
      const formData = new URLSearchParams();
      formData.append('ssid', ssid);
      formData.append('password', password || '');

      const response = await requestDeviceApi('/wifi/save', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: formData.toString()
      }, 10000);

      if (response.ok) {
        const result = await response.json();
        const confirmedDeviceId = normalizeDeviceId(result?.deviceId || '');
        if (
          result?.success !== true ||
          !confirmedDeviceId ||
          !DEVICE_ID_REGEX.test(confirmedDeviceId)
        ) {
          throw new Error(result?.error || 'El ESP32 no aceptó las credenciales.');
        }
        setDeviceId(confirmedDeviceId);
        localStorage.setItem('pending_device_id', confirmedDeviceId);
        setStep(4);
      } else {
        const result = await response.json().catch(() => ({}));
        throw new Error(result?.error || `Error del servidor: ${response.status}`);
      }
    } catch (err) {
      let errorMsg = '';
      if (err.message.includes('Failed to fetch')) {
        errorMsg = 'No se pudo enviar la configuración. Verifica que sigas conectado a "CONFIGURAR WIFI".';
      } else {
        errorMsg = `Error: ${err.message}`;
      }
      setError(errorMsg);
    } finally {
      setIsConnecting(false);
    }
  };

  const goToApp = () => {
    const confirmedDeviceId = normalizeDeviceId(deviceId);
    if (!confirmedDeviceId || !DEVICE_ID_REGEX.test(confirmedDeviceId)) {
      setError('No se encontró un ID válido del ESP32. Vuelve a buscar el dispositivo.');
      setStep(1);
      return;
    }

    localStorage.setItem('pending_device_id', confirmedDeviceId);
    localStorage.setItem('esp32_wifi_configured_device_id', confirmedDeviceId);
    navigate(`/?deviceId=${encodeURIComponent(confirmedDeviceId)}`);
  };

  const retryWiFiConfiguration = () => {
    setNetworks([]);
    setPassword('');
    setSelectedSsid('');
    setUseManual(false);
    setError('Conéctate nuevamente a "CONFIGURAR WIFI" y selecciona otra red o revisa la contraseña.');
    setStep(1);
  };

  return (
    <div className="device-setup">
      <div className="device-setup-card">
        <div className="device-setup-header">
          <h1>🏊 Configurar Control Pileta</h1>
          <p className="device-setup-subtitle">
            {step === 1 && 'Conecta tu teléfono al ESP32'}
            {step === 2 && 'Selecciona tu red WiFi'}
            {step === 3 && 'Ingresa la contraseña'}
            {step === 4 && 'Conectando el ESP32 a tu WiFi...'}
            {step === 5 && 'Revisa el estado del punto de acceso'}
          </p>
        </div>

        {error && (
          <div className="device-setup-error">
            ⚠️ {error}
          </div>
        )}

        {/* Paso 1: Conectar al AP */}
        {step === 1 && (
          <div className="device-setup-step">
            <div className="device-setup-instructions">
              <h3>Instrucciones:</h3>
              <ol>
                <li>Conecta tu teléfono a la red WiFi <strong>"CONFIGURAR WIFI"</strong></li>
                <li>La red no tiene contraseña; si Android pregunta, mantén la conexión aunque no tenga Internet</li>
                <li>El ESP32 solo admite redes domésticas de <strong>2.4 GHz</strong></li>
                <li>Una vez conectado, presiona el botón de abajo</li>
              </ol>
            </div>

            {deviceId && (
              <div className="device-setup-info">
                <small>ID del dispositivo:</small>
                <strong>{deviceId}</strong>
              </div>
            )}

            <button
              onClick={scanNetworks}
              disabled={isScanning}
              className="device-setup-btn device-setup-btn-primary"
            >
              {isScanning ? '🔄 Escaneando...' : '🔍 Buscar redes WiFi'}
            </button>
          </div>
        )}

        {/* Paso 2: Seleccionar red */}
        {step === 2 && (
          <div className="device-setup-step">
            <h3>Redes detectadas por el ESP32:</h3>
            
            {!useManual && networks.length > 0 && (
              <div className="device-setup-networks">
                {networks.map((network, index) => (
                  <label key={index} className="device-setup-network">
                    <input
                      type="radio"
                      name="network"
                      value={network.ssid}
                      checked={selectedSsid === network.ssid}
                      onChange={(e) => setSelectedSsid(e.target.value)}
                    />
                    <span className="device-setup-network-info">
                      <span className="device-setup-network-name">
                        📶 {network.ssid}
                        {network.encryption !== 0 && <span className="device-setup-lock">🔒</span>}
                      </span>
                      <span className="device-setup-signal">
                        {network.rssi > -50 ? '▂▄▆█' : 
                         network.rssi > -70 ? '▂▄▆' : 
                         network.rssi > -80 ? '▂▄' : '▂'}
                      </span>
                    </span>
                  </label>
                ))}
                
                <button
                  onClick={() => setUseManual(true)}
                  className="device-setup-btn device-setup-btn-secondary"
                >
                  ✏️ Ingresar red manualmente
                </button>
              </div>
            )}

            {useManual && (
              <div className="device-setup-manual">
                <label>
                  <strong>Nombre de tu red WiFi (SSID)</strong>
                  <input
                    type="text"
                    placeholder="Ej: MiWiFi-2.4G"
                    value={selectedSsid}
                    onChange={(e) => setSelectedSsid(e.target.value)}
                    className="device-setup-input"
                  />
                </label>
                <button
                  onClick={() => {
                    setUseManual(false);
                    setSelectedSsid('');
                  }}
                  className="device-setup-btn device-setup-btn-secondary"
                >
                  ← Volver a lista de redes
                </button>
              </div>
            )}

            <button
              onClick={() => setStep(3)}
              disabled={!selectedSsid}
              className="device-setup-btn device-setup-btn-primary"
            >
              Continuar →
            </button>
          </div>
        )}

        {/* Paso 3: Ingresar contraseña */}
        {step === 3 && (
          <div className="device-setup-step">
            <div className="device-setup-selected">
              <small>Red seleccionada:</small>
              <strong>{selectedSsid}</strong>
            </div>

            <label>
              <strong>Contraseña WiFi</strong>
              <div className="device-setup-password">
                <input
                  type={showPassword ? 'text' : 'password'}
                  placeholder="Contraseña (déjalo vacío si es abierta)"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="device-setup-input"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="device-setup-toggle-password"
                >
                  {showPassword ? '👁️' : '👁️‍🗨️'}
                </button>
              </div>
            </label>

            <div className="device-setup-actions">
              <button
                onClick={() => setStep(2)}
                className="device-setup-btn device-setup-btn-secondary"
              >
                ← Volver
              </button>
              <button
                onClick={configureWiFi}
                disabled={isConnecting}
                className="device-setup-btn device-setup-btn-primary"
              >
                {isConnecting ? '⏳ Configurando...' : '💾 Configurar ESP32'}
              </button>
            </div>
          </div>
        )}

        {/* Paso 4: Registrando */}
        {step === 4 && (
          <div className="device-setup-step device-setup-loading">
            <div className="device-setup-spinner"></div>
            <h3>Configurando dispositivo...</h3>
            <p>El ESP32 apagará el punto de acceso e intentará conectarse cinco veces.</p>
            <p>El intento puede tardar hasta 30 segundos. La pantalla, el sensor y los botones físicos siguen funcionando.</p>
          </div>
        )}

        {/* Paso 5: Éxito */}
        {step === 5 && (
          <div className="device-setup-step device-setup-success">
            <div className="device-setup-success-icon">✅</div>
            <h3>Prueba de WiFi finalizada</h3>
            <p>Si el punto de acceso no volvió a aparecer, conecta ahora el teléfono a cualquier red con Internet y continúa en la app.</p>
            <p>Si volvió a aparecer, la red o la contraseña no funcionaron; vuelve a configurar el ESP32.</p>
            
            <div className="device-setup-info">
              <small>ID del dispositivo:</small>
              <strong>{deviceId}</strong>
            </div>

            <button
              onClick={goToApp}
              className="device-setup-btn device-setup-btn-primary"
            >
              Ya conecté el teléfono a Internet →
            </button>
            <button
              onClick={retryWiFiConfiguration}
              className="device-setup-btn device-setup-btn-secondary"
            >
              Volvió el AP: intentar otra vez
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
