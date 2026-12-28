import { collection, onSnapshot, orderBy, query, where } from 'firebase/firestore';
import { db } from './firebase';

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

export const PH_CHART_RANGES = [
    { value: 'minute', label: 'Minuto', collection: 'phMinuteReadings', windowMs: 60 * MINUTE_MS },
    { value: 'hour', label: 'Hora', collection: 'phMinuteReadings', windowMs: DAY_MS },
    { value: 'day', label: 'Día', collection: 'phDailyReadings', windowMs: 30 * DAY_MS },
    { value: 'week', label: 'Semana', collection: 'phDailyReadings', windowMs: 84 * DAY_MS },
    { value: 'month', label: 'Mes', collection: 'phDailyReadings', windowMs: 365 * DAY_MS },
];

export const subscribeToPHReadings = (deviceId, range, onReadings, onError) => {
    const selectedRange = PH_CHART_RANGES.find((option) => option.value === range);
    if (!selectedRange) {
        throw new Error(`Intervalo de gráfico no válido: ${range}`);
    }

    const now = Date.now();
    const readingsQuery = query(
        collection(db, 'devices', deviceId, selectedRange.collection),
        where('timestamp', '>=', now - selectedRange.windowMs),
        where('timestamp', '<=', now),
        orderBy('timestamp', 'asc')
    );

    return onSnapshot(
        readingsQuery,
        (snapshot) => onReadings(snapshot.docs.map((readingDoc) => readingDoc.data())),
        onError
    );
};
