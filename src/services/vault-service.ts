import { App, normalizePath, TFile } from 'obsidian';
import { BlueskyPluginSettings, FormattedPostData, PostType } from '../types';
import { MarkdownFormatter } from './formatter';

export class VaultService {
	private knownFolders = new Set<string>();

	constructor(private app: App, private settings: BlueskyPluginSettings) {}

	/**
	 * High-performance batch saving: ensures target folder once and writes files in parallel.
	 */
	async savePostsBatch(posts: FormattedPostData[], customFolder?: string): Promise<{ created: number; updated: number }> {
		if (posts.length === 0) return { created: 0, updated: 0 };

		const targetFolder = customFolder || this.getTargetFolder(posts[0].type);
		await this.ensureFolderExists(targetFolder);

		let created = 0;
		let updated = 0;

		// Process in parallel chunks of 25 to maximize disk throughput without overloading Obsidian
		const CHUNK_SIZE = 25;
		for (let i = 0; i < posts.length; i += CHUNK_SIZE) {
			const chunk = posts.slice(i, i + CHUNK_SIZE);
			const results = await Promise.all(chunk.map(async post => {
				const filename = this.generateFilename(post);
				const filePath = normalizePath(`${targetFolder}/${filename}`);
				const markdownContent = MarkdownFormatter.formatToMarkdown(post);

				const existing = this.app.vault.getAbstractFileByPath(filePath);
				if (existing instanceof TFile) {
					await this.app.vault.modify(existing, markdownContent);
					this.settings.syncedUris[post.id] = filePath;
					return false; // updated
				} else {
					await this.app.vault.create(filePath, markdownContent);
					this.settings.syncedUris[post.id] = filePath;
					return true; // created
				}
			}));

			for (const isNew of results) {
				if (isNew) created++; else updated++;
			}
		}

		return { created, updated };
	}

	/**
	 * Saves a single post to the appropriate folder in the vault.
	 */
	async savePost(post: FormattedPostData, customFolder?: string): Promise<{ file: TFile; isNew: boolean }> {
		const targetFolder = customFolder || this.getTargetFolder(post.type);
		await this.ensureFolderExists(targetFolder);

		const filename = this.generateFilename(post);
		const filePath = normalizePath(`${targetFolder}/${filename}`);
		const markdownContent = MarkdownFormatter.formatToMarkdown(post);

		const existingAbstractFile = this.app.vault.getAbstractFileByPath(filePath);

		if (existingAbstractFile instanceof TFile) {
			await this.app.vault.modify(existingAbstractFile, markdownContent);
			this.settings.syncedUris[post.id] = filePath;
			return { file: existingAbstractFile, isNew: false };
		} else {
			const newFile = await this.app.vault.create(filePath, markdownContent);
			this.settings.syncedUris[post.id] = filePath;
			return { file: newFile, isNew: true };
		}
	}

	/**
	 * Returns the configured folder for each post type.
	 */
	private getTargetFolder(type: PostType): string {
		switch (type) {
			case 'post':
				return this.settings.folderPosts || 'Bluesky/Posts';
			case 'reply':
				return this.settings.folderReplies || 'Bluesky/Replies';
			case 'bookmark':
				return this.settings.folderBookmarks || 'Bluesky/Bookmarks';
			case 'like':
				return this.settings.folderLikes || 'Bluesky/Likes';
			default:
				return 'Bluesky';
		}
	}

	/**
	 * Generates a clean, sanitized filename for the note.
	 */
	private generateFilename(post: FormattedPostData): string {
		const datePrefix = post.createdAt ? post.createdAt.split('T')[0] : new Date().toISOString().split('T')[0];
		const rkey = post.id.split('/').pop() || 'post';

		let snippet = post.text
			.replace(/[#@\[\]]/g, '')
			.replace(/\n+/g, ' ')
			.trim();

		if (snippet.length > 30) {
			snippet = snippet.substring(0, 30).trim();
		}

		if (!snippet) {
			snippet = `${post.authorHandle}`;
		}

		const sanitizedSnippet = this.sanitizeFilename(snippet);
		return `${datePrefix} - ${sanitizedSnippet} - ${rkey}.md`;
	}

	/**
	 * Sanitizes strings for safe filename usage across OS file systems.
	 */
	private sanitizeFilename(text: string): string {
		return text
			// L2: Strip Unicode control characters (U+0000–U+001F)
			.replace(/[\u0000-\u001F]/g, '')
			.replace(/[\/\\:*?"<>|]/g, '-')
			.replace(/\s+/g, ' ')
			.trim();
	}

	/**
	 * Recursively ensures a folder exists in the vault with in-memory caching.
	 */
	private async ensureFolderExists(folderPath: string): Promise<void> {
		const normalized = normalizePath(folderPath);
		if (!normalized || normalized === '/' || normalized === '.') return;
		if (this.knownFolders.has(normalized)) return;

		const parts = normalized.split('/');
		let currentPath = '';

		for (const part of parts) {
			currentPath = currentPath ? `${currentPath}/${part}` : part;
			if (!this.knownFolders.has(currentPath)) {
				const existing = this.app.vault.getAbstractFileByPath(currentPath);
				if (!existing) {
					await this.app.vault.createFolder(currentPath);
				}
				this.knownFolders.add(currentPath);
			}
		}

		this.knownFolders.add(normalized);
	}
}
