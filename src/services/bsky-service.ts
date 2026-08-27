import { BskyAgent, AppBskyFeedDefs, AppBskyEmbedImages, AppBskyEmbedRecord, AppBskyEmbedExternal, AppBskyEmbedRecordWithMedia } from '@atproto/api';
import { FormattedPostData, PostType } from '../types';
import { RateLimiter } from './rate-limiter';

export class BlueskyService {
	private agent: BskyAgent;
	private publicAgent: BskyAgent;
	private currentDid: string | null = null;
	private currentHandle: string | null = null;
	public apiCallCount = 0;

	constructor(serviceUrl: string = 'https://bsky.social') {
		// L1: Enforce HTTPS to prevent token transmission over plaintext
		const safeServiceUrl = (serviceUrl || 'https://bsky.social').replace(/^http:\/\//, 'https://');
		this.agent = new BskyAgent({ service: safeServiceUrl });
		this.publicAgent = new BskyAgent({ service: 'https://public.api.bsky.app' });
	}

	async login(identifier: string, appPassword?: string): Promise<boolean> {
		if (!identifier || !appPassword) {
			return false;
		}

		try {
			this.apiCallCount++;
			const response = await this.agent.login({
				identifier: identifier.trim(),
				password: appPassword.trim(),
			});

			if (response.success) {
				this.currentDid = response.data.did;
				this.currentHandle = response.data.handle;
				return true;
			}
		} catch (e: any) {
			// H1/M3: Log only message string, never raw error object (may contain credentials)
			const msg = e?.message || String(e);
			console.error('Bluesky login error:', msg);
			throw new Error(msg);
		}
		return false;
	}

	async resolveActor(identifier: string): Promise<{ did: string; handle: string }> {
		if (this.currentDid && this.currentHandle) {
			return { did: this.currentDid, handle: this.currentHandle };
		}

		const clean = identifier.trim().replace(/^@/, '');
		const client = this.isAuthenticated() ? this.agent : this.publicAgent;
		this.apiCallCount++;
		try {
			const profile = await client.getProfile({ actor: clean });
			this.currentDid = profile.data.did;
			this.currentHandle = profile.data.handle;
			return { did: profile.data.did, handle: profile.data.handle };
		} catch {
			this.apiCallCount++;
			try {
				const resolved = await client.resolveHandle({ handle: clean });
				this.currentDid = resolved.data.did;
				this.currentHandle = clean;
				return { did: resolved.data.did, handle: clean };
			} catch {
				if (clean.startsWith('did:')) {
					return { did: clean, handle: clean };
				}
				throw new Error(`Could not resolve Bluesky handle or DID: ${identifier}`);
			}
		}
	}

	isAuthenticated(): boolean {
		return !!this.currentDid && this.agent.hasSession;
	}

	/**
	 * Fetches authored posts with automatic cursor pagination to fetch all posts.
	 */
	async fetchAuthoredPosts(
		identifier: string,
		maxTotal = 0, // 0 = all
		onProgress?: (count: number, page: number) => void
	): Promise<FormattedPostData[]> {
		const { did } = await this.resolveActor(identifier);
		const client = this.isAuthenticated() ? this.agent : this.publicAgent;

		const items: FormattedPostData[] = [];
		const seenUris = new Set<string>();
		let cursor: string | undefined = undefined;
		let page = 0;
		const MAX_PAGES = 100; // supports up to 10,000 posts

		while (page < MAX_PAGES) {
			page++;
			this.apiCallCount++;

			const response = await client.getAuthorFeed({
				actor: did,
				filter: 'posts_no_replies',
				limit: 100, // ATProto max page size
				cursor,
			});

			const feed = response.data.feed || [];
			if (feed.length === 0) break;

			for (const feedView of feed) {
				if (feedView.post.author.did === did && !feedView.reply) {
					if (!seenUris.has(feedView.post.uri)) {
						seenUris.add(feedView.post.uri);
						items.push(this.transformFeedViewPost(feedView.post, 'post'));
					}
				}
			}

			if (onProgress) onProgress(items.length, page);

			if (maxTotal > 0 && items.length >= maxTotal) {
				break;
			}

			if (!response.data.cursor || feed.length < 5) {
				break;
			}

			cursor = response.data.cursor;
		}

		return maxTotal > 0 ? items.slice(0, maxTotal) : items;
	}

	/**
	 * Streams authored posts batch-by-batch for real-time processing and disk writing.
	 */
	async fetchAuthoredPostsStreaming(
		identifier: string,
		maxTotal = 0,
		onBatch: (batchItems: FormattedPostData[], page: number) => Promise<void> | void,
		isCancelled?: () => boolean
	): Promise<void> {
		const { did } = await this.resolveActor(identifier);
		const client = this.isAuthenticated() ? this.agent : this.publicAgent;

		const seenUris = new Set<string>();
		let cursor: string | undefined = undefined;
		let page = 0;
		const MAX_PAGES = 100;
		let totalEmitted = 0;

		while (page < MAX_PAGES) {
			if (isCancelled && isCancelled()) break;

			page++;
			this.apiCallCount++;

			const response = await client.getAuthorFeed({
				actor: did,
				filter: 'posts_no_replies',
				limit: 100,
				cursor,
			});

			const feed = response.data.feed || [];
			if (feed.length === 0) break;

			const batchItems: FormattedPostData[] = [];
			for (const feedView of feed) {
				if (feedView.post.author.did === did && !feedView.reply) {
					if (!seenUris.has(feedView.post.uri)) {
						seenUris.add(feedView.post.uri);
						batchItems.push(this.transformFeedViewPost(feedView.post, 'post'));
					}
				}
			}

			if (batchItems.length > 0) {
				totalEmitted += batchItems.length;
				await onBatch(batchItems, page);
			}

			if (maxTotal > 0 && totalEmitted >= maxTotal) {
				break;
			}

			if (!response.data.cursor || feed.length < 5) {
				break;
			}

			cursor = response.data.cursor;
		}
	}

	/**
	 * Streams authored replies batch-by-batch for real-time processing and disk writing.
	 */
	async fetchAuthoredRepliesStreaming(
		identifier: string,
		maxTotal = 0,
		onBatch: (batchItems: FormattedPostData[], page: number) => Promise<void> | void,
		isCancelled?: () => boolean
	): Promise<void> {
		const { did } = await this.resolveActor(identifier);
		const client = this.isAuthenticated() ? this.agent : this.publicAgent;

		const seenUris = new Set<string>();
		let cursor: string | undefined = undefined;
		let page = 0;
		const MAX_PAGES = 100;
		let totalEmitted = 0;

		while (page < MAX_PAGES) {
			if (isCancelled && isCancelled()) break;
			page++;
			this.apiCallCount++;

			const response = await client.getAuthorFeed({
				actor: did,
				filter: 'posts_with_replies',
				limit: 100,
				cursor,
			});

			const feed = response.data.feed || [];
			if (feed.length === 0) break;

			const batchItems: FormattedPostData[] = [];
			for (const feedView of feed) {
				if (feedView.post.author.did === did && feedView.reply) {
					if (!seenUris.has(feedView.post.uri)) {
						seenUris.add(feedView.post.uri);

						let parentUri: string | undefined;
						let parentHandle: string | undefined;

						if (AppBskyFeedDefs.isPostView(feedView.reply.parent)) {
							parentUri = this.buildWebUrl(feedView.reply.parent.author.handle, feedView.reply.parent.uri);
							parentHandle = `@${feedView.reply.parent.author.handle}`;
						}

						batchItems.push(this.transformFeedViewPost(feedView.post, 'reply', parentUri, parentHandle));
					}
				}
			}

			if (batchItems.length > 0) {
				totalEmitted += batchItems.length;
				await onBatch(batchItems, page);
			}

			if (maxTotal > 0 && totalEmitted >= maxTotal) {
				break;
			}

			if (!response.data.cursor || feed.length < 5) {
				break;
			}

			cursor = response.data.cursor;
		}
	}

	/**
	 * Fetches authored replies returning array.
	 */
	async fetchAuthoredReplies(
		identifier: string,
		maxTotal = 0,
		onProgress?: (count: number, page: number) => void
	): Promise<FormattedPostData[]> {
		const items: FormattedPostData[] = [];
		await this.fetchAuthoredRepliesStreaming(identifier, maxTotal, (batch, page) => {
			items.push(...batch);
			if (onProgress) onProgress(items.length, page);
		});
		return maxTotal > 0 ? items.slice(0, maxTotal) : items;
	}

	/**
	 * Fetches user's bookmarked posts with cursor pagination.
	 */
	async fetchBookmarks(
		maxTotal = 0,
		onProgress?: (count: number) => void
	): Promise<FormattedPostData[]> {
		if (!this.isAuthenticated()) {
			throw new Error('Bookmarks are private and require an App Password login.');
		}

		const items: FormattedPostData[] = [];
		let cursor: string | undefined = undefined;
		let page = 0;

		while (page < 50) {
			page++;
			this.apiCallCount++;

			const session = this.agent.session;
			// L1: Always use HTTPS when sending bearer tokens
			const rawOrigin = this.agent.serviceUrl?.origin || 'https://bsky.social';
			const serviceUrl = rawOrigin.replace(/^http:\/\//, 'https://');
			let endpoint = `${serviceUrl}/xrpc/app.bsky.bookmark.getBookmarks?limit=100`;
			if (cursor) {
				endpoint += `&cursor=${encodeURIComponent(cursor)}`;
			}

			const headers: Record<string, string> = { 'Content-Type': 'application/json' };
			if (session?.accessJwt) {
				headers['Authorization'] = `Bearer ${session.accessJwt}`;
			}

			const response = await RateLimiter.fetchWithRateLimit(endpoint, { method: 'GET', headers });
			if (!response.ok) break;

			const data = await response.json();
			if (!data || !Array.isArray(data.bookmarks) || data.bookmarks.length === 0) break;

			for (const bookmark of data.bookmarks) {
				const postItem = bookmark.item || bookmark.post || bookmark;
				if (postItem && AppBskyFeedDefs.isPostView(postItem)) {
					items.push(this.transformFeedViewPost(postItem, 'bookmark'));
				}
			}

			if (onProgress) onProgress(items.length);
			if (maxTotal > 0 && items.length >= maxTotal) break;
			if (!data.cursor) break;

			cursor = data.cursor;
		}

		return maxTotal > 0 ? items.slice(0, maxTotal) : items;
	}

	/**
	 * Fetches user's liked posts with cursor pagination.
	 */
	async fetchLikedPosts(
		identifier: string,
		maxTotal = 0,
		onProgress?: (count: number) => void
	): Promise<FormattedPostData[]> {
		if (!this.isAuthenticated()) {
			throw new Error('Liked posts sync requires an App Password login.');
		}

		const { did } = await this.resolveActor(identifier);
		const items: FormattedPostData[] = [];
		let cursor: string | undefined = undefined;
		let page = 0;

		while (page < 50) {
			page++;
			this.apiCallCount++;

			const response = await this.agent.getActorLikes({
				actor: did,
				limit: 100,
				cursor,
			});

			const feed = response.data.feed || [];
			if (feed.length === 0) break;

			for (const feedView of feed) {
				items.push(this.transformFeedViewPost(feedView.post, 'like'));
			}

			if (onProgress) onProgress(items.length);
			if (maxTotal > 0 && items.length >= maxTotal) break;
			if (!response.data.cursor || feed.length < 5) break;

			cursor = response.data.cursor;
		}

		return maxTotal > 0 ? items.slice(0, maxTotal) : items;
	}

	private transformFeedViewPost(
		post: AppBskyFeedDefs.PostView,
		type: PostType,
		replyToUri?: string,
		replyToHandle?: string
	): FormattedPostData {
		const record = post.record as { text?: string; createdAt?: string; tags?: string[] } | undefined;
		const text = this.resolveFacets(record?.text || '', post);
		const createdAt = record?.createdAt || post.indexedAt;
		const syncedAt = new Date().toISOString();
		const webUrl = this.buildWebUrl(post.author.handle, post.uri);

		const mediaUrls: Array<{ url: string; alt?: string }> = [];
		let quotePost: FormattedPostData['quotePost'];
		let externalCard: FormattedPostData['externalCard'];

		if (post.embed) {
			this.extractEmbeds(post.embed, mediaUrls, q => { quotePost = q; }, e => { externalCard = e; });
		}

		const tags: string[] = ['atproto', type];
		if (record?.tags && Array.isArray(record.tags)) {
			tags.push(...record.tags);
		}

		return {
			id: post.uri,
			uri: webUrl,
			type,
			authorName: post.author.displayName || post.author.handle,
			authorHandle: `@${post.author.handle}`,
			authorDid: post.author.did,
			createdAt,
			syncedAt,
			replyToUri,
			replyToHandle,
			text,
			mediaUrls,
			quotePost,
			externalCard,
			tags: Array.from(new Set(tags)),
		};
	}

	private extractEmbeds(
		embed: AppBskyFeedDefs.PostView['embed'],
		mediaUrls: Array<{ url: string; alt?: string }>,
		setQuote: (q: NonNullable<FormattedPostData['quotePost']>) => void,
		setExternal: (e: NonNullable<FormattedPostData['externalCard']>) => void
	) {
		if (!embed) return;

		if (AppBskyEmbedImages.isView(embed)) {
			for (const img of embed.images) {
				mediaUrls.push({ url: img.fullsize || img.thumb, alt: img.alt });
			}
		}

		if (AppBskyEmbedExternal.isView(embed)) {
			setExternal({
				title: embed.external.title,
				description: embed.external.description,
				uri: embed.external.uri,
				thumb: embed.external.thumb,
			});
		}

		if (AppBskyEmbedRecord.isView(embed)) {
			if (AppBskyEmbedRecord.isViewRecord(embed.record)) {
				const rec = embed.record.value as { text?: string; createdAt?: string } | undefined;
				setQuote({
					authorName: embed.record.author.displayName || embed.record.author.handle,
					authorHandle: `@${embed.record.author.handle}`,
					createdAt: rec?.createdAt || embed.record.indexedAt,
					text: rec?.text || '',
					uri: this.buildWebUrl(embed.record.author.handle, embed.record.uri),
				});
			}
		}

		if (AppBskyEmbedRecordWithMedia.isView(embed)) {
			if (AppBskyEmbedImages.isView(embed.media)) {
				for (const img of embed.media.images) {
					mediaUrls.push({ url: img.fullsize || img.thumb, alt: img.alt });
				}
			}
			if (AppBskyEmbedRecord.isViewRecord(embed.record.record)) {
				const rec = embed.record.record.value as { text?: string; createdAt?: string } | undefined;
				setQuote({
					authorName: embed.record.record.author.displayName || embed.record.record.author.handle,
					authorHandle: `@${embed.record.record.author.handle}`,
					createdAt: rec?.createdAt || embed.record.record.indexedAt,
					text: rec?.text || '',
					uri: this.buildWebUrl(embed.record.record.author.handle, embed.record.record.uri),
				});
			}
		}
	}

	private resolveFacets(text: string, post: AppBskyFeedDefs.PostView): string {
		const record = post.record as { facets?: Array<{ index: { byteStart: number; byteEnd: number }; features: any[] }> } | undefined;
		if (!record?.facets || record.facets.length === 0) {
			return text;
		}

		const encoder = new TextEncoder();
		const decoder = new TextDecoder();
		const bytes = encoder.encode(text);

		const sortedFacets = [...record.facets].sort((a, b) => b.index.byteStart - a.index.byteStart);
		let resultBytes = bytes;

		for (const facet of sortedFacets) {
			const { byteStart, byteEnd } = facet.index;
			if (byteStart < 0 || byteEnd > resultBytes.length || byteStart >= byteEnd) continue;

			const originalSegment = decoder.decode(resultBytes.slice(byteStart, byteEnd));
			let replacement = originalSegment;

			for (const feature of facet.features) {
				if (feature.$type === 'app.bsky.richtext.facet#link' && feature.uri) {
					replacement = `[${originalSegment}](${feature.uri})`;
				} else if (feature.$type === 'app.bsky.richtext.facet#mention' && feature.did) {
					replacement = `[${originalSegment}](https://bsky.app/profile/${feature.did})`;
				} else if (feature.$type === 'app.bsky.richtext.facet#tag' && feature.tag) {
					replacement = `#${feature.tag}`;
				}
			}

			const before = resultBytes.slice(0, byteStart);
			const after = resultBytes.slice(byteEnd);
			const replacementBytes = encoder.encode(replacement);

			const newBytes = new Uint8Array(before.length + replacementBytes.length + after.length);
			newBytes.set(before, 0);
			newBytes.set(replacementBytes, before.length);
			newBytes.set(after, before.length + replacementBytes.length);
			resultBytes = newBytes;
		}

		return decoder.decode(resultBytes);
	}

	private buildWebUrl(handle: string, atUri: string): string {
		const rkey = atUri.split('/').pop();
		return `https://bsky.app/profile/${handle}/post/${rkey}`;
	}
}
