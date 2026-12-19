import { notFound } from 'next/navigation';
import type { Metadata } from 'next';
import { ProfileAvatar } from '@/components/ProfileAvatar';

// Issue #1528: Public profile page
export async function generateMetadata({ params }): Promise<Metadata> {
  const { address } = await Promise.resolve(params);
  return { title: `Profile - ${address.slice(0, 8)}...` };
}

export default async function ProfilePage({ params }) {
  const { address } = await Promise.resolve(params);
  
  // Validate address
  if (!address || !address.match(/^G[A-Z0-9]{55}$/)) {
    notFound();
  }
  
  try {
    const [user, bets, positions] = await Promise.all([
      fetch(`/api/users/${address}`).then(r => r.json()),
      fetch(`/api/users/${address}/bets`).then(r => r.json()),
      fetch(`/api/users/${address}/positions`).then(r => r.json()),
    ]);
    
    return (
      <div>
        {/* F-200: avatar keeps a fixed 64px box and falls back to an address placeholder */}
        <header className="flex items-center gap-4 min-h-[64px]">
          <ProfileAvatar
            address={address}
            avatarUrl={user.avatarUrl ?? user.avatar ?? null}
            displayName={user.displayName}
            size={64}
          />
          <h1 className="min-w-0 break-all">{user.displayName || address}</h1>
        </header>
        <p>Bets: {bets.length}</p>
        <p>Win Rate: {user.winRate}%</p>
        <p>ROI: {user.roi}%</p>
      </div>
    );
  } catch (e) {
    notFound();
  }
}
