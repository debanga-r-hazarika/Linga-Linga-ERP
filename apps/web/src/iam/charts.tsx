import { useState, type ReactNode } from "react";
import { Link } from "react-router";

const chartPalette = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
];

const toneColors: Record<string, string> = {
  ok: "var(--secondary-brand)",
  gain: "var(--secondary-brand)",
  warn: "var(--warning-text)",
  danger: "var(--destructive)",
  loss: "var(--destructive)",
  neutral: "var(--chart-4)",
  c1: "var(--chart-1)",
  c2: "var(--chart-2)",
  c3: "var(--chart-3)",
  c4: "var(--chart-4)",
  c5: "var(--chart-5)",
};

export function ChartCard({
  title,
  subtitle,
  action,
  actions,
  children,
  className = "",
}: {
  title: string;
  subtitle?: string;
  action?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={"iam-panel iam-chart-card " + className}>
      <div className="iam-panel-heading">
        <div>
          <h2>{title}</h2>
          {subtitle && <p className="iam-muted">{subtitle}</p>}
        </div>
        {action ?? actions}
      </div>
      {children}
    </section>
  );
}

export type DistributionItem = {
  id: string;
  label: string;
  value: number;
  detail?: string;
  sublabel?: string;
  to?: string;
  onSelect?: () => void;
  color?: string;
  tone?: string;
};

export function DonutSummary({
  items,
  segments,
  centerValue,
  centerLabel,
  ariaLabel = "Distribution summary",
}: {
  items?: DistributionItem[];
  segments?: DistributionItem[];
  centerValue: string | number;
  centerLabel: string;
  ariaLabel?: string;
}) {
  const entries = (items ?? segments ?? []).map((item, idx) => ({
    ...item,
    color:
      item.color ??
      (item.tone ? toneColors[item.tone] : undefined) ??
      chartPalette[idx % chartPalette.length]!,
  }));
  const [hovered, setHovered] = useState<string | null>(null);
  const total = Math.max(
    1,
    entries.reduce((sum, item) => sum + item.value, 0),
  );
  const radius = 52;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;

  return (
    <div className="iam-donut-layout">
      <div className="iam-donut-wrap">
        <svg
          viewBox="0 0 140 140"
          className="iam-donut-svg"
          role="img"
          aria-label={ariaLabel}
        >
          <circle
            cx="70"
            cy="70"
            r={radius}
            fill="none"
            stroke="var(--surface-container-high)"
            strokeWidth="18"
          />
          {entries
            .filter((item) => item.value > 0)
            .map((item) => {
              const fraction = item.value / total;
              const length = Math.max(2, fraction * circumference);
              const currentOffset = offset;
              offset += fraction * circumference;
              return (
                <circle
                  key={item.id}
                  cx="70"
                  cy="70"
                  r={radius}
                  fill="none"
                  stroke={item.color}
                  strokeWidth={hovered === item.id ? "21" : "18"}
                  strokeDasharray={`${length} ${circumference}`}
                  strokeDashoffset={-currentOffset}
                  transform="rotate(-90 70 70)"
                  onMouseEnter={() => setHovered(item.id)}
                  onMouseLeave={() => setHovered(null)}
                >
                  <title>{`${item.label}: ${item.value.toLocaleString()}`}</title>
                </circle>
              );
            })}
        </svg>
        <div className="iam-donut-center">
          <strong className="iam-tabular">{centerValue}</strong>
          <span>{centerLabel}</span>
        </div>
      </div>
      <ul className="iam-donut-legend">
        {entries.map((item) => {
          const pct = Math.round((item.value / total) * 100);
          const content = (
            <>
              <span
                className="iam-legend-dot"
                style={{ backgroundColor: item.color }}
                aria-hidden="true"
              />
              <span className="iam-legend-name">{item.label}</span>
              <span className="iam-legend-val iam-tabular">
                {item.value.toLocaleString()} ({pct}%)
              </span>
            </>
          );
          return (
            <li
              key={item.id}
              data-highlighted={hovered === item.id ? "true" : undefined}
              onMouseEnter={() => setHovered(item.id)}
              onMouseLeave={() => setHovered(null)}
            >
              {item.to ? (
                <Link className="iam-legend-link" to={item.to}>
                  {content}
                </Link>
              ) : item.onSelect ? (
                <button
                  type="button"
                  className="iam-legend-link"
                  onClick={item.onSelect}
                >
                  {content}
                </button>
              ) : (
                <div className="iam-legend-link">{content}</div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function HorizontalBarList({
  items,
  emptyLabel = "No records in authorized scope.",
}: {
  items: DistributionItem[];
  emptyLabel?: string;
}) {
  if (!items.length) return <p className="iam-muted">{emptyLabel}</p>;
  const max = Math.max(1, ...items.map((item) => item.value));
  return (
    <ul className="iam-bar-list">
      {items.map((item, index) => {
        const width = Math.max(4, Math.round((item.value / max) * 100));
        const color = item.color ?? chartPalette[index % chartPalette.length]!;
        const inner = (
          <>
            <div className="iam-bar-head">
              <span className="iam-bar-label">{item.label}</span>
              <span className="iam-bar-meta iam-tabular">
                {(item.detail ?? item.sublabel)
                  ? `${item.detail ?? item.sublabel} · `
                  : ""}
                {item.value.toLocaleString()}
              </span>
            </div>
            <div className="iam-bar-track" aria-hidden="true">
              <div
                className="iam-bar-fill"
                style={{ width: `${width}%`, backgroundColor: color }}
              />
            </div>
          </>
        );
        return (
          <li key={item.id} className="iam-bar-item">
            {item.to ? (
              <Link className="iam-bar-link" to={item.to}>
                {inner}
              </Link>
            ) : item.onSelect ? (
              <button
                type="button"
                className="iam-bar-link"
                onClick={item.onSelect}
              >
                {inner}
              </button>
            ) : (
              <div className="iam-bar-link">{inner}</div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export function TrendBarChart({
  data,
  points,
  ariaLabel = "Activity trend",
}: {
  data?: { date: string; succeeded: number; failed: number }[];
  points?: { date: string; succeeded: number; failed: number }[];
  ariaLabel?: string;
}) {
  const series = data ?? points ?? [];
  const [showTable, setShowTable] = useState(false);
  if (!series.length)
    return (
      <p className="iam-muted">
        No recorded events during this period in your authorized scope.
      </p>
    );
  const maxTotal = Math.max(
    1,
    ...series.map((row) => row.succeeded + row.failed),
  );
  const barW = 24;
  const gap = 10;
  const width = Math.max(280, series.length * (barW + gap) + 16);
  const height = 112;

  return (
    <div className="iam-trend-wrap">
      <div className="iam-trend-actions">
        <span className="iam-trend-legend">
          <span>
            <i style={{ backgroundColor: "var(--secondary-brand)" }} />
            Succeeded
          </span>
          <span>
            <i style={{ backgroundColor: "var(--destructive)" }} />
            Attention / Failed
          </span>
        </span>
        <button
          type="button"
          className="iam-quiet-link"
          onClick={() => setShowTable((value) => !value)}
        >
          {showTable ? "Chart view" : "Data table"}
        </button>
      </div>
      {showTable ? (
        <div className="iam-workspace-scroll">
          <table className="iam-table">
            <thead>
              <tr>
                <th>Date</th>
                <th>Succeeded</th>
                <th>Failed / Other</th>
              </tr>
            </thead>
            <tbody>
              {series.map((row) => (
                <tr key={row.date}>
                  <td className="iam-identifier">{row.date}</td>
                  <td className="iam-tabular">{row.succeeded}</td>
                  <td className="iam-tabular">{row.failed}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="iam-trend-scroll">
          <svg
            viewBox={`0 0 ${width} ${height + 24}`}
            className="iam-trend-svg"
            role="img"
            aria-label={ariaLabel}
          >
            {series.map((row, index) => {
              const x = 8 + index * (barW + gap);
              const okH = Math.round((row.succeeded / maxTotal) * height);
              const failH = Math.round((row.failed / maxTotal) * height);
              const okY = height - okH - failH;
              const failY = height - failH;
              return (
                <g key={row.date}>
                  <title>{`${row.date}: ${row.succeeded} succeeded, ${row.failed} failed`}</title>
                  {okH > 0 && (
                    <rect
                      x={x}
                      y={okY}
                      width={barW}
                      height={okH}
                      rx="3"
                      fill="var(--secondary-brand)"
                    />
                  )}
                  {failH > 0 && (
                    <rect
                      x={x}
                      y={failY}
                      width={barW}
                      height={failH}
                      rx="3"
                      fill="var(--destructive)"
                    />
                  )}
                  <text
                    x={x + barW / 2}
                    y={height + 16}
                    textAnchor="middle"
                    fontSize="10"
                    fill="var(--muted-foreground)"
                  >
                    {row.date.slice(5)}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      )}
    </div>
  );
}

export function DiffMetricStrip({
  gained,
  lost,
  retained,
  unresolved = 0,
  items,
}: {
  gained?: number;
  lost?: number;
  retained?: number;
  unresolved?: number;
  items?: { label: string; value: number; tone?: string }[];
}) {
  const segments = items
    ? items.map((item, idx) => ({
        key: item.label + idx,
        label: item.label,
        count: item.value,
        color:
          (item.tone ? toneColors[item.tone] : undefined) ?? "var(--chart-4)",
      }))
    : [
        {
          key: "gained",
          label: "Gained",
          count: gained ?? 0,
          color: "var(--secondary-brand)",
        },
        {
          key: "lost",
          label: "Lost",
          count: lost ?? 0,
          color: "var(--destructive)",
        },
        {
          key: "retained",
          label: "Retained",
          count: retained ?? 0,
          color: "var(--chart-4)",
        },
        ...(unresolved > 0
          ? [
              {
                key: "unresolved",
                label: "Unresolved overlap",
                count: unresolved,
                color: "var(--warning-text)",
              },
            ]
          : []),
      ];
  const total = Math.max(
    1,
    segments.reduce((sum, s) => sum + s.count, 0),
  );
  return (
    <div className="iam-diff-strip">
      <div className="iam-diff-bar" aria-hidden="true">
        {segments
          .filter((s) => s.count > 0)
          .map((s) => (
            <div
              key={s.key}
              style={{
                width: `${Math.max(3, (s.count / total) * 100)}%`,
                backgroundColor: s.color,
              }}
            />
          ))}
      </div>
      <div className="iam-diff-labels">
        {segments.map((s) => (
          <span key={s.key} className="iam-tabular">
            <strong>{s.count.toLocaleString()}</strong> {s.label}
          </span>
        ))}
      </div>
    </div>
  );
}
