import { useContext, useEffect, useMemo, useState } from 'react';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from 'recharts';
import { PHContext } from './PHContext';
import InfoHint from './InfoHint';
import { aggregatePHReadings, getPHYAxisDomain, mergeLegacyPHReadings } from './phChartUtils';
import { PH_CHART_RANGES, subscribeToPHReadings } from './phHistoryService';
import './PHChart.css';

const WarningIcon = () => (
    <svg
        xmlns="http://www.w3.org/2000/svg"
        width="1.5em"
        height="1.5em"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
    >
        <path d="M12 2L2 20h20L12 2z"></path>
        <line x1="12" y1="9" x2="12" y2="13"></line>
        <line x1="12" y1="16" x2="12.01" y2="16"></line>
    </svg>
);

const PHChart = ({ phOverride }) => {
    const { deviceId, ph, phHistory, phTolerance, phToleranceRange } = useContext(PHContext);
    const [range, setRange] = useState('hour');
    const [readings, setReadings] = useState([]);
    const [historyStatus, setHistoryStatus] = useState('loading');
    const isLightTheme = document.documentElement.getAttribute('data-theme') === 'light';
    const currentPh = typeof phOverride === 'number' ? phOverride : ph;
    const selectedRange = PH_CHART_RANGES.find((option) => option.value === range);

    useEffect(() => {
        if (!deviceId) {
            setReadings([]);
            setHistoryStatus('empty');
            return undefined;
        }

        setReadings([]);
        setHistoryStatus('loading');

        try {
            return subscribeToPHReadings(
                deviceId,
                range,
                (nextReadings) => {
                    setReadings(nextReadings);
                    setHistoryStatus('ready');
                },
                (error) => {
                    console.error('No se pudo cargar el historial de pH:', error);
                    setHistoryStatus('error');
                }
            );
        } catch (error) {
            console.error('No se pudo iniciar la consulta del historial de pH:', error);
            setHistoryStatus('error');
            return undefined;
        }
    }, [deviceId, range]);

    const chartData = useMemo(() => {
        const now = Date.now();
        const readingsWithLegacy = mergeLegacyPHReadings(
            readings,
            phHistory,
            range,
            now - selectedRange.windowMs,
            now
        );
        return aggregatePHReadings(readingsWithLegacy, range);
    }, [phHistory, readings, range, selectedRange]);
    const yAxisDomain = useMemo(
        () => getPHYAxisDomain(chartData, currentPh),
        [chartData, currentPh]
    );

    const status = useMemo(() => {
        if (currentPh < phTolerance - phToleranceRange) {
            return { color: '#fb7185', label: 'Bajo' };
        }
        if (currentPh > phTolerance + phToleranceRange) {
            return { color: '#f59e0b', label: 'Alto' };
        }
        return { color: '#14b8a6', label: 'OK' };
    }, [currentPh, phTolerance, phToleranceRange]);

    const showWarning = status.label !== 'OK';
    const selectedRangeLabel = selectedRange.label;
    const axisColor = isLightTheme ? '#475569' : 'rgba(148, 163, 184, 0.9)';
    const gridColor = isLightTheme ? 'rgba(100, 116, 139, 0.24)' : 'rgba(148, 163, 184, 0.25)';
    const legendColor = isLightTheme ? '#334155' : '#cbd5e1';
    const tooltipStyles = {
        backgroundColor: isLightTheme ? 'rgba(255, 255, 255, 0.98)' : 'rgba(17, 34, 49, 0.96)',
        border: isLightTheme ? '1px solid rgba(148, 163, 184, 0.45)' : '1px solid rgba(148, 163, 184, 0.35)',
        borderRadius: '0.75rem',
        color: isLightTheme ? '#0f172a' : '#e2e8f0',
    };

    return (
        <div className="chartContainer" data-tutorial="ph-chart">
            <div className="chartHeader" data-tutorial="chart-header">
                <h3 className="chart-title-with-info" data-tutorial="chart-title">
                    <span>Seguimiento de pH por {selectedRangeLabel}</span>
                    <InfoHint
                        size="sm"
                        title="Grafico de pH"
                        text="Las lecturas se agrupan y promedian en intervalos mayores. Se conservan hasta 12 meses; no hay una vista de histórico ilimitado."
                    />
                </h3>
                {showWarning && (
                    <div
                        className={`warningBadge warningBadge--active warningBadge--${status.label.toLowerCase()}`}
                        data-tutorial="chart-warning"
                        style={{ '--warning-color': status.color }}
                        title={`Alerta: pH ${status.label}`}
                    >
                        <WarningIcon />
                    </div>
                )}
            </div>
            <div className="chartRangeSelector">
                <label htmlFor="ph-chart-range">Mostrar:</label>
                <select
                    id="ph-chart-range"
                    value={range}
                    onChange={(event) => setRange(event.target.value)}
                    aria-label="Intervalo de mediciones del gráfico"
                >
                    {PH_CHART_RANGES.map((option) => (
                        <option key={option.value} value={option.value}>
                            {option.label}
                        </option>
                    ))}
                </select>
            </div>
            <div data-tutorial="chart-plot">
                {historyStatus === 'loading' ? (
                    <div className="chartEmptyState" role="status">
                        Cargando mediciones guardadas…
                    </div>
                ) : historyStatus === 'error' ? (
                    <div className="chartEmptyState" role="alert">
                        No se pudieron cargar las mediciones. Comprueba la conexión e inténtalo de nuevo.
                    </div>
                ) : chartData.length === 0 ? (
                    <div className="chartEmptyState" role="status">
                        {deviceId
                            ? 'Aún no hay mediciones guardadas para este intervalo.'
                            : 'Vincula un sensor para ver sus mediciones guardadas.'}
                    </div>
                ) : (
                    <ResponsiveContainer width="100%" height={300}>
                        <LineChart data={chartData}>
                            <CartesianGrid strokeDasharray="3 3" stroke={gridColor} />
                            <XAxis dataKey="label" stroke={axisColor} tick={{ fontSize: 12 }} />
                            <YAxis
                                domain={yAxisDomain}
                                stroke={axisColor}
                                tick={{ fontSize: 12 }}
                                tickFormatter={(value) => value.toFixed(1)}
                            />
                            <Tooltip contentStyle={tooltipStyles} formatter={(value) => value.toFixed(2)} />
                            <Legend wrapperStyle={{ color: legendColor }} />
                            <Line
                                type="monotone"
                                dataKey="value"
                                stroke={status.color}
                                dot={{ fill: status.color, r: 4 }}
                                activeDot={{ r: 6 }}
                                name="pH"
                                strokeWidth={2}
                            />
                        </LineChart>
                    </ResponsiveContainer>
                )}
            </div>
        </div>
    );
};

export default PHChart;
