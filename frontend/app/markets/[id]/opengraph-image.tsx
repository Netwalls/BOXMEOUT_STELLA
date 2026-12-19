/* eslint-disable @next/next/no-img-element */
import { ImageResponse } from "next/og";
import { fetchMarketById, type Market } from "@/lib/api";

export const runtime = "edge";
export const alt = "Market preview";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

interface Props {
  params: { id: string };
}

/** Longer names are cut so they stay on one line inside the fighter column. */
const MAX_NAME_CHARS = 28;

function clipName(name: string | undefined): string {
  const value = (name ?? "").trim();
  if (!value) return "TBA";
  return value.length > MAX_NAME_CHARS ? `${value.slice(0, MAX_NAME_CHARS - 1)}…` : value;
}

/** Smaller type for longer names so they still fit the card. */
function nameFontSize(name: string): number {
  if (name.length > 20) return 28;
  if (name.length > 14) return 32;
  return 36;
}

/** Concise schedule line in UTC, or a placeholder when the date is missing or invalid. */
function formatSchedule(scheduledAt: string | undefined): string {
  const when = scheduledAt ? new Date(scheduledAt) : null;
  if (!when || Number.isNaN(when.getTime())) return "Schedule TBA";
  return `${when.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  })} UTC`;
}

/** Parses a stroop amount (7 decimals) into XLM, or null when it is not a valid integer. */
function toXlm(raw: string | null | undefined): number | null {
  if (raw == null || raw === "") return null;
  try {
    return Number(BigInt(raw)) / 1e7;
  } catch {
    return null;
  }
}

function formatXlm(xlm: number): string {
  return `${xlm.toLocaleString("en-US", { maximumFractionDigits: 2 })} XLM`;
}

function FallbackCard(): JSX.Element {
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "#111827",
      }}
    >
      <span style={{ color: "#F59E0B", fontSize: 48, fontWeight: 800 }}>BOXMEOUT</span>
    </div>
  );
}

export default async function OgImage({ params }: Props): Promise<ImageResponse> {
  const market: Market | null = await fetchMarketById(params.id).catch(() => null);

  // Fallback card when the market is missing or lacks the fields the preview needs
  if (!market || !market.fighterA || !market.fighterB) {
    return new ImageResponse(<FallbackCard />, { ...size });
  }

  const { fighterA, fighterB, scheduledAt, status, poolA, poolB, totalPool } = market;
  const nameA = clipName(fighterA.name);
  const nameB = clipName(fighterB.name);

  // Implied odds from pool sizes; missing or malformed pools fall back to an even split
  const pA = toXlm(poolA) ?? 0;
  const pB = toXlm(poolB) ?? 0;
  const total = pA + pB;
  const oddsA = total > 0 ? Math.round((pA / total) * 100) : 50;
  const oddsB = 100 - oddsA;

  const schedule = formatSchedule(scheduledAt);
  const poolTotal = toXlm(totalPool) ?? (total > 0 ? total : null);
  const phase = status ?? null;

  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        background: "#111827",
        padding: "60px 80px",
        fontFamily: "sans-serif",
      }}
    >
      {/* Brand */}
      <div style={{ display: "flex", marginBottom: 40 }}>
        <span style={{ color: "#F59E0B", fontSize: 28, fontWeight: 800, letterSpacing: 2 }}>
          BOXMEOUT
        </span>
      </div>

      {/* Fighters row */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flex: 1,
        }}
      >
        {/* Fighter A */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 12,
            flex: 1,
            minWidth: 0,
          }}
        >
          <div
            style={{
              width: 120,
              height: 120,
              borderRadius: "50%",
              background: "#1F2937",
              border: "3px solid #F59E0B",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: 48,
            }}
          >
            🥊
          </div>
          <span
            style={{
              color: "#FFFFFF",
              fontSize: nameFontSize(nameA),
              fontWeight: 700,
              textAlign: "center",
              maxWidth: 360,
              whiteSpace: "nowrap",
              overflow: "hidden",
            }}
          >
            {nameA}
          </span>
          <span style={{ color: "#9CA3AF", fontSize: 20 }}>{fighterA.record ?? ""}</span>
          <div
            style={{
              background: "#F59E0B",
              color: "#000",
              fontWeight: 800,
              fontSize: 28,
              padding: "6px 20px",
              borderRadius: 8,
            }}
          >
            {oddsA}%
          </div>
        </div>

        {/* VS and compact market summary */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 8,
            padding: "0 40px",
          }}
        >
          <span style={{ color: "#F59E0B", fontSize: 52, fontWeight: 900 }}>VS</span>
          {phase && (
            <span
              style={{
                color: "#111827",
                background: "#D1D5DB",
                fontSize: 16,
                fontWeight: 700,
                padding: "3px 12px",
                borderRadius: 999,
                textTransform: "uppercase",
                letterSpacing: 1,
              }}
            >
              {phase}
            </span>
          )}
          <span style={{ color: "#D1D5DB", fontSize: 18 }}>{schedule}</span>
          {fighterA.weightClass && (
            <span style={{ color: "#6B7280", fontSize: 16 }}>{fighterA.weightClass}</span>
          )}
          {poolTotal !== null && (
            <span style={{ color: "#9CA3AF", fontSize: 16 }}>Pool {formatXlm(poolTotal)}</span>
          )}
        </div>

        {/* Fighter B */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 12,
            flex: 1,
            minWidth: 0,
          }}
        >
          <div
            style={{
              width: 120,
              height: 120,
              borderRadius: "50%",
              background: "#1F2937",
              border: "3px solid #6366F1",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: 48,
            }}
          >
            🥊
          </div>
          <span
            style={{
              color: "#FFFFFF",
              fontSize: nameFontSize(nameB),
              fontWeight: 700,
              textAlign: "center",
              maxWidth: 360,
              whiteSpace: "nowrap",
              overflow: "hidden",
            }}
          >
            {nameB}
          </span>
          <span style={{ color: "#9CA3AF", fontSize: 20 }}>{fighterB.record ?? ""}</span>
          <div
            style={{
              background: "#6366F1",
              color: "#fff",
              fontWeight: 800,
              fontSize: 28,
              padding: "6px 20px",
              borderRadius: 8,
            }}
          >
            {oddsB}%
          </div>
        </div>
      </div>

      {/* Odds bar */}
      <div
        style={{
          display: "flex",
          height: 12,
          borderRadius: 6,
          overflow: "hidden",
          marginTop: 40,
        }}
      >
        <div style={{ width: `${oddsA}%`, background: "#F59E0B" }} />
        <div style={{ width: `${oddsB}%`, background: "#6366F1" }} />
      </div>

      {/* Footer */}
      <div
        style={{
          display: "flex",
          justifyContent: "center",
          marginTop: 20,
          color: "#6B7280",
          fontSize: 16,
        }}
      >
        Decentralized boxing prediction market on Stellar
      </div>
    </div>,
    { ...size }
  );
}
