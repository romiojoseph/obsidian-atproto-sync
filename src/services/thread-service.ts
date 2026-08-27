import { App, normalizePath, TFile } from 'obsidian';
import { BlueskyPluginSettings, CompiledThread, ThreadPostItem, ParsedBlueskyUrl } from '../types';
import { RateLimiter } from './rate-limiter';

function isThreadViewPost(node: any): boolean {
	return Boolean(node && node.post && node.post.uri && node.post.author);
}

function findDirectSelfReply(currentNode: any, authorDid: string, authorHandle: string): any | null {
	if (!currentNode || !Array.isArray(currentNode.replies) || currentNode.replies.length === 0) return null;

	const candidates = currentNode.replies.filter((r: any) => {
		if (!isThreadViewPost(r)) return false;
		const did = r.post?.author?.did;
		const handle = r.post?.author?.handle;
		return did === authorDid || handle === authorHandle;
	});

	if (candidates.length === 0) return null;
	return candidates[0];
}

export class ThreadService {
	private readonly PUBLIC_API = 'https://public.api.bsky.app/xrpc';

	constructor(private app: App, private settings: BlueskyPluginSettings) {}

	/**
	 * Parses an ATProto URL from any supported client domain (bsky.app, blacksky, mu.social, deck.blue, etc.)
	 */
	parsePostUrl(rawUrl: string): ParsedBlueskyUrl | null {
		if (!rawUrl || typeof rawUrl !== 'string') return null;

		const trimmed = rawUrl.trim();

		// Handle at:// protocol URIs (e.g. at://did:plc:xxx/app.bsky.feed.post/3lnogvai7bs2l)
		if (trimmed.startsWith('at://')) {
			const parts = trimmed.replace('at://', '').split('/');
			if (parts.length >= 3 && parts[1] === 'app.bsky.feed.post') {
				return {
					handleOrDid: parts[0],
					rkey: parts[2],
					originDomain: 'bsky.app',
				};
			}
		}

		try {
			const urlObj = new URL(trimmed);
			const domain = urlObj.hostname.toLowerCase();
			const pathname = urlObj.pathname;

			// Format: /profile/{handleOrDid}/post/{rkey}
			const postMatch = pathname.match(/\/profile\/([^\/]+)\/post\/([^\/\?#]+)/);
			if (postMatch) {
				const handleOrDid = postMatch[1];
				const rkey = postMatch[2];
				if (handleOrDid && rkey) {
					return {
						handleOrDid,
						rkey,
						originDomain: domain,
					};
				}
			}
		} catch {
			// Invalid URL
		}

		return null;
	}

	/**
	 * Fetches actor profile data (DID, handle, displayName).
	 */
	async fetchProfile(actor: string): Promise<{ did: string; handle: string; displayName?: string }> {
		const clean = actor.trim().replace(/^@/, '');
		const url = `${this.PUBLIC_API}/app.bsky.actor.getProfile?actor=${encodeURIComponent(clean)}`;
		const response = await RateLimiter.fetchWithRateLimit(url);
		if (!response.ok) {
			const errText = await response.text();
			throw new Error(`Failed to resolve profile for ${actor}: ${errText}`);
		}
		const data = await response.json();
		return {
			did: data.did,
			handle: data.handle,
			displayName: data.displayName,
		};
	}

	/**
	 * Fetches post thread tree from ATProto AppView.
	 */
	async fetchThread(atUri: string, depth: number = 1000, parentHeight: number = 1000): Promise<any> {
		const url = `${this.PUBLIC_API}/app.bsky.feed.getPostThread?uri=${encodeURIComponent(atUri)}&depth=${depth}&parentHeight=${parentHeight}`;
		const response = await RateLimiter.fetchWithRateLimit(url);
		if (!response.ok) {
			const errText = await response.text();
			throw new Error(`Failed to fetch thread for ${atUri}: ${errText}`);
		}
		return await response.json();
	}

	/**
	 * Exact thread collection matching bsky-read Next.js implementation:
	 * 1. Resolves profile and canonical AT-URI.
	 * 2. Fetches initial thread tree.
	 * 3. Traverses up to true root if needed.
	 * 4. Walks direct self-reply chain and records branch links.
	 * 5. Sequentially follows continuations across batches until exhausted.
	 */
	async fetchAndCompileThread(
		rawUrl: string,
		onProgress?: (message: string, count: number) => void,
		isCancelled?: () => boolean
	): Promise<CompiledThread> {
		const parsed = this.parsePostUrl(rawUrl);
		if (!parsed) {
			throw new Error('Invalid Bluesky post URL format or unsupported domain.');
		}

		const { handleOrDid, rkey, originDomain } = parsed;

		if (onProgress) onProgress('Resolving author profile...', 0);
		const profile = await this.fetchProfile(handleOrDid);
		if (!profile?.did) {
			throw new Error(`Could not fetch profile or DID for: ${handleOrDid}`);
		}

		const authorDid = profile.did;
		const authorHandle = `@${profile.handle}`;
		const rawAuthorHandle = profile.handle;
		const authorName = profile.displayName || profile.handle;

		const currentAtUri = `at://${authorDid}/app.bsky.feed.post/${rkey}`;
		const rootWebUrl = `https://${originDomain}/profile/${rawAuthorHandle}/post/${rkey}`;

		if (onProgress) onProgress('Fetching thread data from public AppView...', 0);
		const threadData = await this.fetchThread(currentAtUri, 1000, 1000);

		if (!threadData?.thread || !isThreadViewPost(threadData.thread)) {
			if (threadData?.thread?.$type === 'app.bsky.feed.defs#notFoundPost') {
				throw new Error(`Post not found at URI: ${currentAtUri}`);
			}
			if (threadData?.thread?.$type === 'app.bsky.feed.defs#blockedPost') {
				throw new Error('Cannot load thread: The root post is blocked.');
			}
			throw new Error('Failed to fetch valid thread data from AT Protocol AppView.');
		}

		// Find the root post of the thread by traversing up the parent chain
		let rootPostNode = threadData.thread;
		while (rootPostNode.parent && isThreadViewPost(rootPostNode.parent)) {
			rootPostNode = rootPostNode.parent;
		}

		const collectedPosts: ThreadPostItem[] = [];
		const seenUris = new Set<string>();

		// Initial collection from root node using direct self-reply walker
		const initialResult = this.collectAuthorPosts(
			rootPostNode,
			rawAuthorHandle,
			authorDid,
			originDomain,
			collectedPosts,
			seenUris,
			0
		);

		if (onProgress) {
			onProgress('Traversing author self-reply sequence...', collectedPosts.length);
		}

		// Sequential continuation loop: fetch follow-up threads from lastUri
		let currentUriToFetch: string | null = initialResult.lastUri;
		let continueCount = 0;
		const MAX_CONTINUATION = 200;

		while (currentUriToFetch && continueCount < MAX_CONTINUATION) {
			if (isCancelled && isCancelled()) {
				break;
			}

			continueCount++;
			if (onProgress) {
				onProgress(`Fetching continuation batch ${continueCount}...`, collectedPosts.length);
			}

			try {
				const followUpData = await this.fetchThread(currentUriToFetch, 1000, 1000);

				if (followUpData?.thread && isThreadViewPost(followUpData.thread)) {
					const parentPostView = followUpData.thread;
					const directSelfReply = findDirectSelfReply(parentPostView, authorDid, rawAuthorHandle);

					if (directSelfReply) {
						const prevCount = collectedPosts.length;
						const followUpResult = this.collectAuthorPosts(
							directSelfReply,
							rawAuthorHandle,
							authorDid,
							originDomain,
							collectedPosts,
							seenUris,
							collectedPosts.length
						);

						if (collectedPosts.length > prevCount && followUpResult.lastUri) {
							currentUriToFetch = followUpResult.lastUri;
						} else {
							currentUriToFetch = null;
						}
					} else {
						currentUriToFetch = null;
					}
				} else {
					currentUriToFetch = null;
				}
			} catch (err) {
				console.error('Continuation query completed:', err);
				break;
			}
		}

		if (collectedPosts.length === 0) {
			throw new Error('No posts by the author found in this thread sequence.');
		}

		const firstPostDate = collectedPosts[0].createdAt;
		const lastPostDate = collectedPosts[collectedPosts.length - 1].createdAt;

		const markdown = this.generateThreadMarkdown({
			rootUri: currentAtUri,
			rootWebUrl,
			authorName,
			authorHandle,
			authorDid,
			firstPostDate,
			lastPostDate,
			postCount: collectedPosts.length,
			posts: collectedPosts,
			originDomain,
		});

		return {
			rootUri: currentAtUri,
			rootWebUrl,
			authorName,
			authorHandle,
			authorDid,
			firstPostDate,
			lastPostDate,
			postCount: collectedPosts.length,
			posts: collectedPosts,
			markdown,
		};
	}

	/**
	 * Collects author posts matching bsky-read's collectAuthorPosts.
	 */
	private collectAuthorPosts(
		node: any,
		authorHandle: string,
		authorDid: string,
		originDomain: string,
		collected: ThreadPostItem[],
		seenUris: Set<string>,
		startIndex: number
	): { lastUri: string | null; postCount: number } {
		if (!node || !isThreadViewPost(node)) {
			return { lastUri: null, postCount: 0 };
		}

		let current: any = node;
		let lastUri: string | null = null;
		let foundCount = 0;

		while (isThreadViewPost(current)) {
			const post = current.post;
			const postAuthorDid = post?.author?.did;
			const postAuthorHandle = post?.author?.handle;

			if (postAuthorDid !== authorDid && postAuthorHandle !== authorHandle) {
				break;
			}

			const currentUri = post?.uri;
			if (currentUri && seenUris.has(currentUri)) break;
			if (currentUri) seenUris.add(currentUri);

			const currentPostIndex = startIndex + foundCount + 1;

			// Find branch URLs (multiple self-replies at this node)
			const allSelfReplies = (current.replies || []).filter((r: any) => {
				if (!isThreadViewPost(r)) return false;
				return r.post?.author?.did === authorDid || r.post?.author?.handle === authorHandle;
			});

			const branchUrls = allSelfReplies.slice(1).map((r: any) => {
				const rkey = r.post.uri?.split('/').pop() || '';
				return `https://${originDomain}/profile/${r.post.author?.handle}/post/${rkey}`;
			});

			const item = this.transformPost(post, currentPostIndex, originDomain, branchUrls);
			collected.push(item);
			foundCount++;
			lastUri = post.uri;

			// Follow first direct self-reply
			current = findDirectSelfReply(current, authorDid, authorHandle);
		}

		return { lastUri, postCount: foundCount };
	}

	private transformPost(
		post: any,
		postIndex: number,
		originDomain: string,
		branchUrls?: string[]
	): ThreadPostItem {
		const record = post.record || {};
		const rawText = this.resolveFacets(record.text || '', record.facets, originDomain);
		// M2: Sanitize triple-dash sequences that could terminate YAML frontmatter prematurely
		const text = rawText.replace(/^---$/gm, '\u2014\u2014\u2014');
		const createdAt = record.createdAt || post.indexedAt || new Date().toISOString();
		const rkey = post.uri ? post.uri.split('/').pop() || '' : '';
		const webUrl = `https://${originDomain}/profile/${post.author?.handle}/post/${rkey}`;

		const mediaUrls: Array<{ url: string; alt?: string }> = [];
		let quotePost: ThreadPostItem['quotePost'];
		let externalCard: ThreadPostItem['externalCard'];

		if (post.embed) {
			this.extractEmbeds(post.embed, originDomain, mediaUrls, q => { quotePost = q; }, e => { externalCard = e; });
		}

		return {
			id: post.uri,
			uri: webUrl,
			postIndex,
			authorName: post.author?.displayName || post.author?.handle,
			authorHandle: `@${post.author?.handle}`,
			authorDid: post.author?.did,
			createdAt,
			text,
			mediaUrls,
			quotePost,
			externalCard,
			branchUrls: branchUrls && branchUrls.length > 0 ? branchUrls : undefined,
		};
	}

	private resolveFacets(text: string, facets: any[] | undefined, originDomain: string): string {
		if (!facets || facets.length === 0) return text;

		const encoder = new TextEncoder();
		const decoder = new TextDecoder();
		const bytes = encoder.encode(text);

		const sortedFacets = [...facets].sort((a, b) => b.index.byteStart - a.index.byteStart);
		let resultBytes = bytes;

		for (const facet of sortedFacets) {
			const { byteStart, byteEnd } = facet.index;
			if (byteStart < 0 || byteEnd > resultBytes.length || byteStart >= byteEnd) continue;

			const originalSegment = decoder.decode(resultBytes.slice(byteStart, byteEnd));
			let replacement = originalSegment;

			for (const feature of facet.features || []) {
				if (feature.$type === 'app.bsky.richtext.facet#link' && feature.uri) {
					replacement = `[${originalSegment}](${feature.uri})`;
				} else if (feature.$type === 'app.bsky.richtext.facet#mention' && feature.did) {
					replacement = `[${originalSegment}](https://${originDomain}/profile/${feature.did})`;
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

	private extractEmbeds(
		embed: any,
		originDomain: string,
		mediaUrls: Array<{ url: string; alt?: string }>,
		setQuote: (q: NonNullable<ThreadPostItem['quotePost']>) => void,
		setExternal: (e: NonNullable<ThreadPostItem['externalCard']>) => void
	) {
		if (!embed || !embed.$type) return;

		const embedType = embed.$type.toLowerCase();

		if (embedType.includes('images#view') && Array.isArray(embed.images)) {
			for (const img of embed.images) {
				mediaUrls.push({ url: img.fullsize || img.thumb, alt: img.alt });
			}
		}

		if (embedType.includes('external#view') && embed.external) {
			setExternal({
				title: embed.external.title,
				description: embed.external.description,
				uri: embed.external.uri,
				thumb: embed.external.thumb,
			});
		}

		if (embedType.includes('record#view') && embed.record) {
			const rec = embed.record.value || embed.record;
			const rkey = embed.record.uri ? embed.record.uri.split('/').pop() || '' : '';
			setQuote({
				authorName: embed.record.author?.displayName || embed.record.author?.handle,
				authorHandle: `@${embed.record.author?.handle}`,
				createdAt: rec.createdAt || embed.record.indexedAt,
				text: rec.text || '',
				uri: `https://${originDomain}/profile/${embed.record.author?.handle}/post/${rkey}`,
			});
		}

		if (embedType.includes('recordwithmedia#view') || embedType.includes('record_with_media#view')) {
			if (embed.media) {
				this.extractEmbeds(embed.media, originDomain, mediaUrls, setQuote, setExternal);
			}
			if (embed.record) {
				const recNode = embed.record.record || embed.record;
				if (recNode && recNode.author) {
					const rec = recNode.value || recNode;
					const rkey = recNode.uri ? recNode.uri.split('/').pop() || '' : '';
					setQuote({
						authorName: recNode.author.displayName || recNode.author.handle,
						authorHandle: `@${recNode.author.handle}`,
						createdAt: rec.createdAt || recNode.indexedAt,
						text: rec.text || '',
						uri: `https://${originDomain}/profile/${recNode.author.handle}/post/${rkey}`,
					});
				}
			}
		}
	}

	generateThreadMarkdown(data: {
		rootUri: string;
		rootWebUrl: string;
		authorName: string;
		authorHandle: string;
		authorDid: string;
		firstPostDate: string;
		lastPostDate: string;
		postCount: number;
		posts: ThreadPostItem[];
		originDomain: string;
	}): string {
		const domainTag = data.originDomain.replace(/[\.\:]/g, '-');
		const tags = ['atproto', 'thread', domainTag];

		const frontmatter = [
			'---',
			`uri: "${data.rootUri}"`,
			`url: "${data.rootWebUrl}"`,
			`type: thread`,
			`author_name: "${this.escapeYaml(data.authorName)}"`,
			`author_handle: "${data.authorHandle}"`,
			`author_did: "${data.authorDid}"`,
			`first_post_date: "${data.firstPostDate}"`,
			`last_post_date: "${data.lastPostDate}"`,
			`posts_in_thread: ${data.postCount}`,
			`synced_at: "${new Date().toISOString()}"`,
			`tags:\n${tags.map(t => `  - ${t}`).join('\n')}`,
			'---',
		].join('\n');

		const bodyParts: string[] = [];
		const formattedDate = this.formatDisplayDate(data.firstPostDate);
		bodyParts.push(`# Thread by ${data.authorName} (${data.authorHandle})`);
		bodyParts.push('');
		bodyParts.push(`> [!note] **AT Protocol Thread** (${data.postCount} posts)`);
		bodyParts.push(`> **Author:** [${data.authorHandle}](https://${data.originDomain}/profile/${data.authorHandle.replace('@', '')})`);
		bodyParts.push(`> **Started:** \`${formattedDate}\` | [View on ${data.originDomain}](${data.rootWebUrl})`);
		bodyParts.push('');
		bodyParts.push('---');
		bodyParts.push('');

		for (const p of data.posts) {
			bodyParts.push(`### ${p.postIndex}/${data.postCount} · \`${this.formatDisplayDate(p.createdAt)}\``);
			bodyParts.push('');

			if (p.text && p.text.trim()) {
				bodyParts.push(p.text.trim());
				bodyParts.push('');
			}

			if (p.mediaUrls && p.mediaUrls.length > 0) {
				for (const media of p.mediaUrls) {
					bodyParts.push(`![${media.alt || 'Image'}](${media.url})`);
				}
				bodyParts.push('');
			}

			if (p.quotePost) {
				bodyParts.push(`> [!quote] Quoted: **${p.quotePost.authorName}** (${p.quotePost.authorHandle})`);
				const qLines = p.quotePost.text.split('\n').map(l => `> ${l}`).join('\n');
				bodyParts.push(qLines);
				bodyParts.push(`> \n> [Original Post](${p.quotePost.uri})`);
				bodyParts.push('');
			}

			if (p.externalCard) {
				bodyParts.push(`> [!info] [${p.externalCard.title}](${p.externalCard.uri})`);
				if (p.externalCard.description) {
					bodyParts.push(`> ${p.externalCard.description}`);
				}
				if (p.externalCard.thumb) {
					bodyParts.push(`> ![](${p.externalCard.thumb})`);
				}
				bodyParts.push('');
			}

			if (p.branchUrls && p.branchUrls.length > 0) {
				bodyParts.push(`> *Author also branched here:* ${p.branchUrls.map(u => `[Branch Link](${u})`).join(', ')}`);
				bodyParts.push('');
			}

			bodyParts.push('---');
			bodyParts.push('');
		}

		return `${frontmatter}\n\n${bodyParts.join('\n').trim()}\n`;
	}

	async saveThreadNote(compiled: CompiledThread): Promise<{ file: TFile; filePath: string }> {
		const baseFolder = this.settings.folderThreads || 'Bluesky/Threads';
		await this.ensureFolderExists(baseFolder);

		const filename = this.generateThreadFilename(compiled);
		const filePath = normalizePath(`${baseFolder}/${filename}`);

		const existing = this.app.vault.getAbstractFileByPath(filePath);
		if (existing instanceof TFile) {
			await this.app.vault.modify(existing, compiled.markdown);
			return { file: existing, filePath };
		} else {
			const file = await this.app.vault.create(filePath, compiled.markdown);
			return { file, filePath };
		}
	}

	private generateThreadFilename(compiled: CompiledThread): string {
		const rawName = compiled.authorName || compiled.authorHandle.replace('@', '');
		const cleanName = rawName.replace(/[\\/:*?"<>|#^\[\]]/g, '').trim() || 'Bluesky';
		const datePart = compiled.firstPostDate ? compiled.firstPostDate.split('T')[0] : new Date().toISOString().split('T')[0];
		const rkey = compiled.rootUri.split('/').pop() || 'thread';

		return `${cleanName} - Thread on ${datePart} (${rkey}).md`;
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
		return str.replace(/"/g, '\\"').replace(/\n/g, ' ');
	}
}
