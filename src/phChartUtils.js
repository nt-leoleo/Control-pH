const formatDate = (timestamp) =>
    new Date(timestamp + 12 * 60 * 60 * 1000).toLocaleDateString('es-AR', {
        day: '2-digit',
        month: '2-digit',
        timeZone: 'UTC',
    });

const getBucket = (timestamp, range) => {
    const date = new Date(timestamp);

    if (range === 'minute') {
        const minuteStart = Math.floor(timestamp / 60000) * 60000;
        return {
            key: minuteStart,
            timestamp: minuteStart,
            label: new Date(minuteStart).toLocaleTimeString('es-AR', {
                hour: '2-digit',
                minute: '2-digit',
            }),
        };
    }

    if (range === 'hour') {
        const hourStart = new Date(date);
        hourStart.setMinutes(0, 0, 0);
        const hour = String(hourStart.getHours()).padStart(2, '0');
        return {
            key: [
                hourStart.getFullYear(),
                hourStart.getMonth(),
                hourStart.getDate(),
                hourStart.getHours(),
            ].join('-'),
            timestamp: hourStart.getTime(),
            label: `${hour}:00`,
        };
    }

    if (range === 'day') {
        const dayStart = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
        return {
            key: dayStart,
            timestamp: dayStart,
            label: formatDate(dayStart),
        };
    }

    if (range === 'week') {
        const dayStart = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
        const dayOfWeek = new Date(dayStart).getUTCDay();
        const mondayOffset = (dayOfWeek + 6) % 7;
        const weekStart = dayStart - mondayOffset * 24 * 60 * 60 * 1000;
        return {
            key: weekStart,
            timestamp: weekStart,
            label: formatDate(weekStart),
        };
    }

    if (range === 'month') {
        const monthStart = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
        return {
            key: monthStart,
            timestamp: monthStart,
            label: new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 15))
                .toLocaleDateString('es-AR', { month: 'short', year: 'numeric', timeZone: 'UTC' }),
        };
    }

    return null;
};

export const aggregatePHReadings = (readings, range) => {
    const buckets = new Map();

    readings.forEach((reading) => {
        const timestamp = Number(reading?.timestamp);
        if (!Number.isFinite(timestamp)) {
            return;
        }

        const bucket = getBucket(timestamp, range);
        if (!bucket) {
            return;
        }

        const sum = range === 'day' || range === 'week' || range === 'month'
            ? Number(reading.sum)
            : Number(reading.value);
        const count = range === 'day' || range === 'week' || range === 'month'
            ? Number(reading.count)
            : 1;
        if (!Number.isFinite(sum) || !Number.isFinite(count) || count <= 0) {
            return;
        }

        const existing = buckets.get(bucket.key) || {
            ...bucket,
            sum: 0,
            count: 0,
        };
        existing.sum += sum;
        existing.count += count;
        buckets.set(bucket.key, existing);
    });

    return [...buckets.values()]
        .sort((left, right) => left.timestamp - right.timestamp)
        .map(({ sum, count, ...bucket }) => ({
            ...bucket,
            value: sum / count,
        }));
};

export const mergeLegacyPHReadings = (readings, legacyReadings, range, rangeStart, now) => {
    if (range === 'minute') {
        return readings;
    }

    const occupancyRange = range === 'hour' ? 'hour' : 'day';
    const occupiedBuckets = new Set();
    readings.forEach((reading) => {
        const timestamp = Number(reading?.timestamp);
        if (Number.isFinite(timestamp)) {
            occupiedBuckets.add(getBucket(timestamp, occupancyRange)?.key);
        }
    });

    const includedLegacyBuckets = new Set();
    const normalizedLegacyReadings = legacyReadings.flatMap((reading) => {
        const timestamp = Number(reading?.timestamp);
        const value = Number(reading?.value);
        if (
            !Number.isFinite(timestamp) ||
            timestamp < rangeStart ||
            timestamp > now ||
            !Number.isFinite(value) ||
            value < 0 ||
            value > 14
        ) {
            return [];
        }

        const bucket = getBucket(timestamp, occupancyRange);
        if (occupiedBuckets.has(bucket?.key) || includedLegacyBuckets.has(bucket?.key)) {
            return [];
        }

        includedLegacyBuckets.add(bucket.key);
        return [{ timestamp, value, sum: value, count: 1 }];
    });

    return [...readings, ...normalizedLegacyReadings];
};

export const normalizePHRealtimeReadings = (storedReadings, source, rangeStart, now) =>
    Object.values(storedReadings || {}).flatMap((reading) => {
        const timestamp = Number(reading?.timestamp);
        if (
            !Number.isFinite(timestamp)
            || timestamp < rangeStart
            || timestamp > now + 60 * 1000
        ) {
            return [];
        }

        if (source === 'phDailyReadings') {
            const sum = Number(reading.sum);
            const count = Number(reading.count);
            return Number.isFinite(sum) && Number.isFinite(count) && count > 0
                ? [{ timestamp, sum, count }]
                : [];
        }

        const value = Number(reading.value);
        return Number.isFinite(value) && value >= 0 && value <= 14
            ? [{ timestamp, value }]
            : [];
    });

export const getPHYAxisDomain = (readings, currentPH) => {
    const values = [
        ...readings.map((reading) => Number(reading.value)),
        ...(typeof currentPH === 'number' ? [currentPH] : []),
    ].filter((value) => Number.isFinite(value) && value >= 0 && value <= 14);

    if (values.length === 0) {
        return [4, 10];
    }

    const minValue = Math.min(...values);
    const maxValue = Math.max(...values);
    const margin = Math.max((maxValue - minValue) * 0.1, 0.5);

    return [
        Math.max(0, Math.min(4, minValue - margin)),
        Math.min(14, Math.max(10, maxValue + margin)),
    ];
};
