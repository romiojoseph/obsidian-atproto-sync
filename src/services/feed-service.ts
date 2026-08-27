import { App, normalizePath, TFile } from 'obsidian';
import { BlueskyPluginSettings, FormattedPostData } from '../types';
import { RateLimiter } from './rate-limiter';

export type FeedKind = 'custom_feed' | 'list_feed';

export interface ParsedFeedTarget {
	kind: FeedKind;
	actor: string;
	rkey: string;
	atUri: string;
	webUrl: string;
	originDomain: string;
}

export interface FeedMetadata {
	kind: FeedKind;
	name: string;
	creatorHandle: string;
	creatorName?: string;
	description?: string;
	atUri: string;
	webUrl: string;
}

export interface CompiledFeedSnapshot {
	metadata: FeedMetadata;
	fetchedAt: string;
	timeDisplay: string;
	postCount: number;
	posts: FormattedPostData[];
	markdown: string;
}

export class FeedService {
	private readonly PUBLIC_API = 'https://public.api.bsky.app/xrpc';

	constructor(private app: App, private settings: BlueskyPluginSettings) {}

	/**
	 * Parses a Custom Feed or List Feed URL or AT-URI.
	 */
	parseFeedTarget(rawInput: string): ParsedFeedTarget | null {
		if (!rawInput || typeof rawInput !== 'string') return null;

		const trimmed = rawInput.trim();

		// Case 1: AT-URI format
		// at://{did}/app.bsky.feed.generator/{rkey}
		// at://{did}/app.bsky.graph.list/{rkey}
		if (trimmed.startsWith('at://')) {
			const parts = trimmed.replace('at://', '').split('/');
			if (parts.length >= 3) {
				const actor = parts[0];
				const collection = parts[1];
				const rkey = parts[2];

				if (collection === 'app.bsky.feed.generator') {
					return {
						kind: 'custom_feed',
						actor,
						rkey,
						atUri: trimmed,
						webUrl: `https://bsky.app/profile/${actor}/feed/${rkey}`,
						originDomain: 'bsky.app',
					};
				} else if (collection === 'app.bsky.graph.list') {
					return {
						kind: 'list_feed',
						actor,
						rkey,
						atUri: trimmed,
						webUrl: `https://bsky.app/profile/${actor}/lists/${rkey}`,
						originDomain: 'bsky.app',
					};
				}
			}
		}

		// Case 2: Web URL format
		// https://{domain}/profile/{actor}/feed/{rkey}
		// https://{domain}/profile/{actor}/lists/{rkey}
		try {
			const urlObj = new URL(trimmed);
			const domain = urlObj.hostname.toLowerCase();
			const pathname = urlObj.pathname;

			const feedMatch = pathname.match(/\/profile\/([^\/]+)\/feed\/([^\/\?#]+)/);
			if (feedMatch) {
				const actor = feedMatch[1];
				const rkey = feedMatch[2];
				return {
					kind: 'custom_feed',
					actor,
					rkey,
					atUri: `at://${actor}/app.bsky.feed.generator/${rkey}`,
					webUrl: `https://${domain}/profile/${actor}/feed/${rkey}`,
					originDomain: domain,
				};
			}

			const listMatch = pathname.match(/\/profile\/([^\/]+)\/lists\/([^\/\?#]+)/);
			if (listMatch) {
				const actor = listMatch[1];
				const rkey = listMatch[2];
				return {
					kind: 'list_feed',
					actor,
					rkey,
					atUri: `at://${actor}/app.bsky.graph.list/${rkey}`,
					webUrl: `https://${domain}/profile/${actor}/lists/${rkey}`,
					originDomain: domain,
				};
			}
		} catch {
			// Invalid URL
		}

		return null;
	}

	/**
	 * Resolves handle to DID.
	 */
	async resolveDid(actor: string): Promise<string> {
		const clean = actor.trim().replace(/^@/, '');
		if (clean.startsWith('did:')) return clean;

		const url = `${this.PUBLIC_API}/app.bsky.actor.getProfile?actor=${encodeURIComponent(clean)}`;
		const res = await RateLimiter.fetchWithRateLimit(url);
		if (!res.ok) {
			throw new Error(`Could not resolve actor: ${actor}`);
		}
		const data = await res.json();
		return data.did;
	}

	/**
	 * Fetches metadata for a feed generator or a list.
	 */
	async fetchFeedMetadata(target: ParsedFeedTarget): Promise<FeedMetadata> {
		const did = await this.resolveDid(target.actor);
		const canonicalAtUri = target.kind === 'custom_feed'
			? `at://${did}/app.bsky.feed.generator/${target.rkey}`
			: `at://${did}/app.bsky.graph.list/${target.rkey}`;

		if (target.kind === 'custom_feed') {
			const url = `${this.PUBLIC_API}/app.bsky.feed.getFeedGenerator?feed=${encodeURIComponent(canonicalAtUri)}`;
			const res = await RateLimiter.fetchWithRateLimit(url);
			if (res.ok) {
				const data = await res.json();
				const view = data.view || {};
				return {
					kind: 'custom_feed',
					name: view.displayName || target.rkey,
					creatorHandle: view.creator?.handle || target.actor,
					creatorName: view.creator?.displayName,
					description: view.description,
					atUri: canonicalAtUri,
					webUrl: target.webUrl,
				};
			}
		} else {
			const url = `${this.PUBLIC_API}/app.bsky.graph.getList?list=${encodeURIComponent(canonicalAtUri)}&limit=1`;
			const res = await RateLimiter.fetchWithRateLimit(url);
			if (res.ok) {
				const data = await res.json();
				const list = data.list || {};
				return {
					kind: 'list_feed',
					name: list.name || target.rkey,
					creatorHandle: list.creator?.handle || target.actor,
					creatorName: list.creator?.displayName,
					description: list.description,
					atUri: canonicalAtUri,
					webUrl: target.webUrl,
				};
			}
		}

		return {
			kind: target.kind,
			name: target.rkey,
			creatorHandle: target.actor,
			atUri: canonicalAtUri,
			webUrl: target.webUrl,
		};
	}

	/**
	 * Fetches posts from a custom feed or list feed with 100 per page cursor pagination.
	 */
	async fetchFeedPosts(
		target: ParsedFeedTarget,
		maxPosts: number = 100,
		onProgress?: (fetchedCount: number, page: number) => void,
		isCancelled?: () => boolean
	): Promise<CompiledFeedSnapshot> {
		const metadata = await this.fetchFeedMetadata(target);
		const items: FormattedPostData[] = [];
		const seenUris = new Set<string>();

		let cursor: string | undefined = undefined;
		let page = 0;
		const MAX_PAGES = Math.ceil(maxPosts / 100);

		while (page < MAX_PAGES && items.length < maxPosts) {
			if (isCancelled && isCancelled()) {
				break;
			}

			page++;
			const limit = Math.min(100, maxPosts - items.length);

			let endpoint = target.kind === 'custom_feed'
				? `${this.PUBLIC_API}/app.bsky.feed.getFeed?feed=${encodeURIComponent(metadata.atUri)}&limit=${limit}`
				: `${this.PUBLIC_API}/app.bsky.feed.getListFeed?list=${encodeURIComponent(metadata.atUri)}&limit=${limit}`;

			if (cursor) {
				endpoint += `&cursor=${encodeURIComponent(cursor)}`;
			}

			const res = await RateLimiter.fetchWithRateLimit(endpoint);
			if (!res.ok) {
				const errText = await res.text();
				throw new Error(`Failed fetching ${target.kind}: ${errText}`);
			}

			const data = await res.json();
			const feed = data.feed || [];
			if (feed.length === 0) break;

			for (const item of feed) {
				const postView = item.post;
				if (postView && !seenUris.has(postView.uri)) {
					seenUris.add(postView.uri);
					items.push(this.transformFeedItem(postView, target.originDomain));
				}
			}

			if (onProgress) onProgress(items.length, page);

			if (!data.cursor || feed.length < 5 || items.length >= maxPosts) {
				break;
			}

			cursor = data.cursor;
		}

		if (items.length === 0) {
			throw new Error(`No posts found in ${metadata.name}.`);
		}

		const now = new Date();
		const fetchedAt = now.toISOString();
		const timeDisplay = this.formatExactTime(now); // e.g. "11:47 AM 12 Jan 2026"

		const markdown = this.generateFeedMarkdown(metadata, items, fetchedAt, timeDisplay);

		return {
			metadata,
			fetchedAt,
			timeDisplay,
			postCount: items.length,
			posts: items,
			markdown,
		};
	}

	/**
	 * Saves compiled feed snapshot to a single .md file named by time.
	 */
	async saveFeedSnapshot(snapshot: CompiledFeedSnapshot): Promise<{ file: TFile; filePath: string }> {
		const baseRoot = snapshot.metadata.kind === 'custom_feed'
			? (this.settings.folderFeeds || 'Bluesky/Feeds')
			: (this.settings.folderListFeeds || 'Bluesky/List Feeds');

		const cleanName = (snapshot.metadata.name || 'Feed').replace(/[\\/:*?"<>|#^\[\]]/g, '').trim() || 'Feed';
		const targetFolder = `${baseRoot}/${cleanName}`;
		await this.ensureFolderExists(targetFolder);

		// Windows safe filename for "11:47 AM 12 Jan 2026.md" -> "11.47 AM 12 Jan 2026.md"
		const safeTimeFilename = snapshot.timeDisplay.replace(/:/g, '.');
		const filename = `${safeTimeFilename}.md`;
		const filePath = normalizePath(`${targetFolder}/${filename}`);

		const existing = this.app.vault.getAbstractFileByPath(filePath);
		if (existing instanceof TFile) {
			await this.app.vault.modify(existing, snapshot.markdown);
			return { file: existing, filePath };
		} else {
			const file = await this.app.vault.create(filePath, snapshot.markdown);
			return { file, filePath };
		}
	}

	private transformFeedItem(post: any, originDomain: string): FormattedPostData {
		const record = post.record || {};
		// M2: Sanitize post text to prevent YAML/Markdown injection via triple-dash sequences
		const rawText = record.text || '';
		const text = rawText.replace(/^---$/gm, '\u2014\u2014\u2014');
		const createdAt = record.createdAt || post.indexedAt || new Date().toISOString();
		const rkey = post.uri ? post.uri.split('/').pop() || '' : '';
		// H2: Always use the already-validated originDomain from parseFeedTarget
		const webUrl = `https://${originDomain}/profile/${post.author?.handle}/post/${rkey}`;

		const mediaUrls: Array<{ url: string; alt?: string }> = [];
		if (post.embed?.images && Array.isArray(post.embed.images)) {
			for (const img of post.embed.images) {
				mediaUrls.push({ url: img.fullsize || img.thumb, alt: img.alt });
			}
		}

		return {
			id: post.uri,
			uri: webUrl,
			type: 'post',
			authorName: post.author?.displayName || post.author?.handle,
			authorHandle: `@${post.author?.handle}`,
			authorDid: post.author?.did,
			createdAt,
			syncedAt: new Date().toISOString(),
			text,
			mediaUrls,
			tags: ['atproto', 'bluesky', 'feed'],
		};
	}

	private generateFeedMarkdown(
		metadata: FeedMetadata,
		posts: FormattedPostData[],
		fetchedAt: string,
		timeDisplay: string
	): string {
		const kindLabel = metadata.kind === 'custom_feed' ? 'Custom Feed' : 'List Feed';
		const frontmatter = [
			'---',
			`feed_type: "${metadata.kind}"`,
			`feed_name: "${this.escapeYaml(metadata.name)}"`,
			`feed_uri: "${metadata.atUri}"`,
			`feed_url: "${metadata.webUrl}"`,
			`fetched_at: "${fetchedAt}"`,
			`fetch_time: "${timeDisplay}"`,
			`posts_in_snapshot: ${posts.length}`,
			`tags:`,
			`  - atproto`,
			`  - bluesky`,
			`  - ${metadata.kind.replace('_', '-')}`,
			'---',
		].join('\n');

		const body: string[] = [];
		body.push(`# ${metadata.name} · ${timeDisplay}`);
		body.push('');
		body.push(`> [!info] **${kindLabel}:** [${metadata.name}](${metadata.webUrl}) by @${metadata.creatorHandle} | **Fetched:** \`${timeDisplay}\` | **Posts:** ${posts.length}`);
		if (metadata.description) {
			body.push(`> *${metadata.description.replace(/\n+/g, ' ')}*`);
		}
		body.push('');
		body.push('---');
		body.push('');

		posts.forEach((p, idx) => {
			const indexNum = idx + 1;
			const postDate = this.formatDisplayDate(p.createdAt);

			body.push(`### ${indexNum}/${posts.length} · ${p.authorName} (${p.authorHandle}) · \`${postDate}\``);
			body.push('');

			if (p.text && p.text.trim()) {
				body.push(p.text.trim());
				body.push('');
			}

			if (p.mediaUrls && p.mediaUrls.length > 0) {
				for (const m of p.mediaUrls) {
					body.push(`![${m.alt || 'Image'}](${m.url})`);
				}
				body.push('');
			}

			body.push(`[View on Bluesky](${p.uri})`);
			body.push('');
			body.push('---');
			body.push('');
		});

		return `${frontmatter}\n\n${body.join('\n').trim()}\n`;
	}

	/**
	 * Formats date to requested: "11:47 AM 12 Jan 2026"
	 */
	private formatExactTime(d: Date): string {
		const hours = d.getHours();
		const minutes = d.getMinutes();
		const ampm = hours >= 12 ? 'PM' : 'AM';
		const hour12 = hours % 12 === 0 ? 12 : hours % 12;
		const minStr = minutes < 10 ? `0${minutes}` : `${minutes}`;

		const day = d.getDate();
		const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
		const month = months[d.getMonth()];
		const year = d.getFullYear();

		return `${hour12}:${minStr} ${ampm} ${day} ${month} ${year}`;
	}

	private formatDisplayDate(isoString: string): string {
		try {
			const d = new Date(isoString);
			return d.toLocaleString(undefined, {
				year: 'numeric',
				month: 'short',
				day: 'numeric',
				hour: '2-digit',
				minute: '2-digit',
			});
		} catch {
			return isoString;
		}
	}

	private escapeYaml(str: string): string {
		// L3: Escape backslash FIRST, then quote (matching formatter.ts order)
		return str.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ');
	}

	private async ensureFolderExists(path: string): Promise<void> {
		const normalized = normalizePath(path);
		if (!normalized || normalized === '/' || normalized === '.') return;

		const parts = normalized.split('/');
		let currentPath = '';

		for (const part of parts) {
			currentPath = currentPath ? `${currentPath}/${part}` : part;
			const existing = this.app.vault.getAbstractFileByPath(currentPath);
			if (!existing) {
				try {
					await this.app.vault.createFolder(currentPath);
				} catch (e: any) {
					if (!e.message?.includes('Folder already exists')) throw e;
				}
			}
		}
	}
}
