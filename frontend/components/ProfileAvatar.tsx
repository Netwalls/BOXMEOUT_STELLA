"use client";

import { useEffect, useState } from "react";

// F-200: Wallet profile avatar with an address-derived placeholder.
//
// The avatar box always reserves the same dimensions, so a slow, missing or
// broken remote image never shifts the profile header. When there is no URL or
// the image fails to load, a deterministic placeholder derived from the wallet
// address is shown instead, with an accessible name that still identifies the
// profile.

export interface ProfileAvatarProps {
  address: string;
  avatarUrl?: string | null;
  displayName?: string | null;
  /** Rendered width and height in pixels. */
  size?: number;
}

/** Stable 32-bit hash of the address, used to pick placeholder colours. */
export function hashAddress(address: string): number {
  let hash = 0;
  for (let i = 0; i < address.length; i++) {
    hash = (hash * 31 + address.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}

/** Two characters after the leading "G" of a Stellar public key, e.g. "GABC…" → "AB". */
export function addressInitials(address: string): string {
  const body = address.startsWith("G") ? address.slice(1) : address;
  return (body.slice(0, 2) || "?").toUpperCase();
}

export function placeholderColors(address: string): { background: string; foreground: string } {
  const hue = hashAddress(address) % 360;
  return {
    background: `hsl(${hue} 55% 32%)`,
    foreground: `hsl(${hue} 80% 88%)`,
  };
}

function shortAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 4)}…${address.slice(-4)}` : address;
}

export function ProfileAvatar({
  address,
  avatarUrl,
  displayName,
  size = 64,
}: ProfileAvatarProps): JSX.Element {
  const [failed, setFailed] = useState(false);

  // A new URL gets a fresh attempt.
  useEffect(() => {
    setFailed(false);
  }, [avatarUrl]);

  const name = displayName?.trim() || shortAddress(address);
  const showImage = Boolean(avatarUrl) && !failed;
  const boxStyle = { width: size, height: size, minWidth: size, minHeight: size };

  if (showImage) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- arbitrary remote hosts
      <img
        src={avatarUrl as string}
        alt={`Avatar for ${name}`}
        width={size}
        height={size}
        style={boxStyle}
        onError={() => setFailed(true)}
        className="rounded-full object-cover bg-gray-800 shrink-0"
        data-testid="profile-avatar-image"
      />
    );
  }

  const { background, foreground } = placeholderColors(address);
  return (
    <span
      role="img"
      aria-label={`Placeholder avatar for ${name}`}
      title={address}
      style={{ ...boxStyle, background, color: foreground, fontSize: Math.round(size * 0.36) }}
      className="inline-flex items-center justify-center rounded-full font-mono font-bold select-none shrink-0"
      data-testid="profile-avatar-placeholder"
    >
      <span aria-hidden="true">{addressInitials(address)}</span>
    </span>
  );
}
