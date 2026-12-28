import { onValue, orderByChild, query, ref, startAt } from 'firebase/database';
import { database } from './firebase';
import { normalizePHRealtimeReadings } from './phChartUtils';

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

export const PH_CHART_RANGES = [
    { value: 'minute', label: 'Minuto', source: 'phMinuteReadings', windowMs: 60 * MINUTE_MS },
    { value: 'hour', label: 'Hora', source: 'phMinuteReadings', windowMs: DAY_MS },
    { value: 'day', label: 'Día', source: 'phDailyReadings', windowMs: 30 * DAY_MS },
    { value: 'week', label: 'Semana', source: 'phDailyReadings', windowMs: 84 * DAY_MS },
    { value: 'month', label: 'Mes', source: 'phDailyReadings', windowMs: 365 * DAY_MS },
];

export const subscribeToPHReadings = (deviceId, range, onReadings, onError) => {
    const selectedRange = PH_CHART_RANGES.find((option) => option.value === range);
    if (!selectedRange) {
        throw new Error(`Intervalo de gráfico no válido: ${range}`);
    }

    const rangeStart = Date.now() - selectedRange.windowMs;
    const readingsQuery = query(
        ref(database, `devices/${deviceId}/${selectedRange.source}`),
        orderByChild('timestamp'),
        startAt(rangeStart)
    );

    return onValue(
        readingsQuery,
        (snapshot) => {
            const now = Date.now();
            onReadings(normalizePHRealtimeReadings(
                snapshot.val(),
                selectedRange.source,
                now - selectedRange.windowMs,
                now
            ));
        },
        onError
    );
};
