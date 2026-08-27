import { ActorSearchResult } from '../types';
import { RateLimiter } from './rate-limiter';

export const PUBLIC_ATPROTO_ENDPOINT = 'https://public.api.bsky.app/xrpc';

export class ActorService {
	/**
	 * Searches for actors/users matching a query across exact profile resolution,
	 * searchActorsTypeahead, and searchActors using the public ATProto AppView.
	 */
	async searchActors(query: string, limit = 8): Promise<ActorSearchResult[]> {
		if (!query || query.trim().length === 0) {
			return [];
		}

		const clean = query.trim().replace(/^@/, '');
		const resultsMap = new Map<string, ActorSearchResult>();

		// 1. Direct exact profile check (handles exact handles like 'techdirt.com', 'bsky.app', or DIDs)
		try {
			const res = await RateLimiter.fetchWithRateLimit(
				`${PUBLIC_ATPROTO_ENDPOINT}/app.bsky.actor.getProfile?actor=${encodeURIComponent(clean)}`
			);
			if (res.ok) {
				const profile = await res.json();
				if (profile && profile.did) {
					resultsMap.set(profile.did, {
						did: profile.did,
						handle: profile.handle,
						displayName: profile.displayName || profile.handle,
						avatar: profile.avatar,
						description: profile.description,
					});
				}
			}
		} catch {
			// Not an exact single profile match, continue to search
		}

		// 2. Typeahead search (fast prefix and handle matching)
		try {
			const res = await RateLimiter.fetchWithRateLimit(
				`${PUBLIC_ATPROTO_ENDPOINT}/app.bsky.actor.searchActorsTypeahead?q=${encodeURIComponent(clean)}&limit=${limit}`
			);
			if (res.ok) {
				const data = await res.json();
				if (data && Array.isArray(data.actors)) {
					for (const a of data.actors) {
						if (a && a.did && !resultsMap.has(a.did)) {
							resultsMap.set(a.did, {
								did: a.did,
								handle: a.handle,
								displayName: a.displayName || a.handle,
								avatar: a.avatar,
								description: a.description,
							});
						}
					}
				}
			}
		} catch (e) {
			console.warn('searchActorsTypeahead failed:', e);
		}

		// 3. Full-text search fallback (if still under limit)
		if (resultsMap.size < limit) {
			try {
				const res = await RateLimiter.fetchWithRateLimit(
					`${PUBLIC_ATPROTO_ENDPOINT}/app.bsky.actor.searchActors?q=${encodeURIComponent(clean)}&limit=${limit}`
				);
				if (res.ok) {
					const data = await res.json();
					if (data && Array.isArray(data.actors)) {
						for (const a of data.actors) {
							if (a && a.did && !resultsMap.has(a.did)) {
								resultsMap.set(a.did, {
									did: a.did,
									handle: a.handle,
									displayName: a.displayName || a.handle,
									avatar: a.avatar,
									description: a.description,
								});
							}
						}
					}
				}
			} catch (e) {
				console.warn('searchActors fallback failed:', e);
			}
		}

		return Array.from(resultsMap.values()).slice(0, limit);
	}
}
