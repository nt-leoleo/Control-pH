import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter, Routes, Route } from "react-router-dom";
import { Capacitor } from '@capacitor/core';
import { StatusBar } from '@capacitor/status-bar';
import { CapacitorUpdater } from '@capgo/capacitor-updater';
import App from "./App.jsx";
import DeviceSetup from "./DeviceSetup.jsx";
import { PHProvider } from "./PHContext";
import ErrorBoundary from "./ErrorBoundary";
import "./index.css";

const tryNotifyAppReady = async () => {
  if (!Capacitor.isNativePlatform()) return;

  try {
    await CapacitorUpdater.notifyAppReady();
    console.log('[OTA] notifyAppReady sent');
  } catch (error) {
    console.warn('[OTA] notifyAppReady failed:', error?.message || error);
  }
};

const configureAndroidStatusBar = async () => {
  if (Capacitor.getPlatform() !== 'android') return;

  document.documentElement.style.setProperty('--android-status-bar-inset', '24px');

  try {
    await StatusBar.setOverlaysWebView({ overlay: true });
    const statusBarInfo = await StatusBar.getInfo();
    if (Number.isFinite(statusBarInfo.height) && statusBarInfo.height > 0) {
      document.documentElement.style.setProperty(
        '--android-status-bar-inset',
        `${statusBarInfo.height}px`
      );
    }
  } catch (error) {
    console.error('[Android] No se pudo configurar el espacio de la barra de estado:', error);
  }

};

const startApp = async () => {
  await configureAndroidStatusBar();
  tryNotifyAppReady();

  createRoot(document.getElementById("root")).render(
    <StrictMode>
      <ErrorBoundary>
        <BrowserRouter>
          <PHProvider>
            <Routes>
              <Route path="/setup" element={<DeviceSetup />} />
              <Route path="/*" element={<App />} />
            </Routes>
          </PHProvider>
        </BrowserRouter>
      </ErrorBoundary>
    </StrictMode>
  );
};

startApp();
