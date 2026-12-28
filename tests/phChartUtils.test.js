import assert from 'node:assert/strict';
import test from 'node:test';
import {
    aggregatePHReadings,
    getPHYAxisDomain,
    mergeLegacyPHReadings,
    normalizePHRealtimeReadings,
} from '../src/phChartUtils.js';

test('averages minute readings into hourly points', () => {
    const readings = [
        { timestamp: Date.UTC(2025, 0, 1, 10, 5), value: 6 },
        { timestamp: Date.UTC(2025, 0, 1, 10, 50), value: 8 },
    ];

    assert.deepEqual(
        aggregatePHReadings(readings, 'hour').map(({ value }) => value),
        [7]
    );
});

test('weights daily rollups by their minute sample counts for weekly averages', () => {
    const readings = [
        { timestamp: Date.UTC(2025, 0, 6), sum: 360, count: 60 },
        { timestamp: Date.UTC(2025, 0, 7), sum: 210, count: 30 },
    ];

    const [weeklyReading] = aggregatePHReadings(readings, 'week');
    assert.equal(weeklyReading.value, 570 / 90);
});

test('normalizes RTDB minute points and ignores invalid or stale entries', () => {
    const readings = normalizePHRealtimeReadings({
        current: { timestamp: 200, value: 7.2 },
        old: { timestamp: 99, value: 7 },
        invalid: { timestamp: 300, value: 18 },
    }, 'phMinuteReadings', 100, 250);

    assert.deepEqual(readings, [{ timestamp: 200, value: 7.2 }]);
});

test('preserves weighted RTDB daily aggregates', () => {
    const readings = normalizePHRealtimeReadings({
        today: { timestamp: 200, sum: 24, count: 3, average: 8 },
        invalid: { timestamp: 210, sum: 0, count: 0 },
    }, 'phDailyReadings', 100, 250);

    assert.deepEqual(readings, [{ timestamp: 200, sum: 24, count: 3 }]);
});

test('keeps legacy hourly readings only for buckets without new minute data', () => {
    const liveReadings = [
        { timestamp: Date.UTC(2025, 0, 1, 10, 5), value: 6 },
    ];
    const legacyReadings = [
        { timestamp: Date.UTC(2025, 0, 1, 9, 50), value: 5 },
        { timestamp: Date.UTC(2025, 0, 1, 10, 50), value: 8 },
    ];

    const mergedReadings = mergeLegacyPHReadings(
        liveReadings,
        legacyReadings,
        'hour',
        0,
        Date.UTC(2025, 0, 2)
    );

    assert.deepEqual(
        aggregatePHReadings(mergedReadings, 'hour').map(({ value }) => value),
        [5, 6]
    );
});

test('uses 4-10 by default and expands for values outside that range', () => {
    assert.deepEqual(getPHYAxisDomain([], 7.4), [4, 10]);
    assert.deepEqual(getPHYAxisDomain([{ value: 12 }], 7.4), [4, 12.5]);
    assert.deepEqual(getPHYAxisDomain([{ value: 2 }], 7.4), [1.46, 10]);
});
