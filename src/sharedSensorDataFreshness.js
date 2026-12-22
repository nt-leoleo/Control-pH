export const createSensorFreshnessTracker = (maxAgeMs, now = Date.now) => {
    const observations = new Map();

    const isRecentAt = (lastSeenAt, currentTime) =>
        lastSeenAt !== null &&
        lastSeenAt !== undefined &&
        currentTime - lastSeenAt < maxAgeMs;

    return {
        observe(deviceId, sourceTimestamp, isInitialSnapshot) {
            const currentTime = now();
            const previous = observations.get(deviceId);
            let lastSeenAt = null;

            if (!previous) {
                lastSeenAt = isInitialSnapshot ? null : currentTime;
            } else if (isInitialSnapshot) {
                lastSeenAt = previous.sourceTimestamp === sourceTimestamp
                    ? previous.lastSeenAt
                    : null;
            } else {
                lastSeenAt = currentTime;
            }

            observations.set(deviceId, { sourceTimestamp, lastSeenAt });

            return {
                lastSeenAt,
                isRecent: isRecentAt(lastSeenAt, currentTime)
            };
        },
        isRecent(deviceId) {
            return isRecentAt(observations.get(deviceId)?.lastSeenAt, now());
        }
    };
};
