import { FormattedPostData, PostType } from '../types';

export class MarkdownFormatter {
	/**
	 * Formats a post into a complete Obsidian Markdown note with YAML frontmatter properties.
	 */
	static formatToMarkdown(data: FormattedPostData): string {
		const frontmatter = this.generateFrontmatter(data);
		const body = this.generateBody(data);
		return `${frontmatter}\n\n${body}\n`;
	}

	/**
	 * Builds standard Obsidian properties (YAML frontmatter)
	 * Excludes like/repost/reply count statistics, includes timing properties.
	 */
	private static generateFrontmatter(data: FormattedPostData): string {
		const tagsList = data.tags.map(t => `  - "${this.escapeYaml(t)}"`).join('\n');
		
		const lines = [
			'---',
			`id: "${this.escapeYaml(data.id)}"`,
			`uri: "${this.escapeYaml(data.uri)}"`,
			`type: "${data.type}"`,
			`author_name: "${this.escapeYaml(data.authorName)}"`,
			// L4: Apply escapeYaml to handle and DID to prevent YAML injection
			`author_handle: "${this.escapeYaml(data.authorHandle)}"`,
			`author_did: "${this.escapeYaml(data.authorDid)}"`,
			`created_at: "${data.createdAt}"`,
			`synced_at: "${data.syncedAt}"`,
		];

		if (data.replyToUri) {
			lines.push(`reply_to_uri: "${this.escapeYaml(data.replyToUri)}"`);
		}
		if (data.replyToHandle) {
			lines.push(`reply_to_handle: "${this.escapeYaml(data.replyToHandle)}"`);
		}

		if (data.tags.length > 0) {
			lines.push('tags:');
			lines.push(tagsList);
		}

		lines.push('---');
		return lines.join('\n');
	}

	/**
	 * Generates the human-readable Markdown body with headers, rich content, and embeds.
	 */
	private static generateBody(data: FormattedPostData): string {
		const parts: string[] = [];

		// Header with author and timing
		const displayDate = this.formatDisplayDate(data.createdAt);
		const typeBadge = this.getTypeBadge(data.type);

		parts.push(`> [!note] ${typeBadge} by **${data.authorName}** ([${data.authorHandle}](https://bsky.app/profile/${data.authorHandle}))`);
		parts.push(`> **Posted:** \`${displayDate}\` | [View on Bluesky](${data.uri})`);
		parts.push('');

		// In case of a reply, show reference
		if (data.replyToHandle && data.replyToUri) {
			parts.push(`> *Replying to [${data.replyToHandle}](${data.replyToUri})*`);
			parts.push('');
		}

		// Post text content
		if (data.text && data.text.trim().length > 0) {
			parts.push(data.text.trim());
			parts.push('');
		}

		// Media images
		if (data.mediaUrls && data.mediaUrls.length > 0) {
			parts.push('### Media');
			for (const media of data.mediaUrls) {
				const altText = media.alt ? this.escapeMarkdown(media.alt) : 'Bluesky Image';
				parts.push(`![${altText}](${media.url})`);
			}
			parts.push('');
		}

		// Quoted Post embed
		if (data.quotePost) {
			parts.push(`> [!quote] Quoted: **${data.quotePost.authorName}** (${data.quotePost.authorHandle}) - \`${this.formatDisplayDate(data.quotePost.createdAt)}\``);
			const quotedLines = data.quotePost.text.split('\n').map(l => `> ${l}`).join('\n');
			parts.push(quotedLines);
			parts.push(`> \n> [Original Post](${data.quotePost.uri})`);
			parts.push('');
		}

		// External Card embed
		if (data.externalCard) {
			parts.push(`> [!info] [${data.externalCard.title}](${data.externalCard.uri})`);
			if (data.externalCard.description) {
				parts.push(`> ${data.externalCard.description}`);
			}
			if (data.externalCard.thumb) {
				parts.push(`> ![](${data.externalCard.thumb})`);
			}
			parts.push('');
		}

		return parts.join('\n').trim();
	}

	private static getTypeBadge(type: PostType): string {
		switch (type) {
			case 'post': return 'Post';
			case 'reply': return 'Reply';
			case 'bookmark': return 'Bookmark';
			case 'like': return 'Liked Post';
			default: return 'Bluesky Item';
		}
	}

	private static formatDisplayDate(isoString: string): string {
		try {
			const d = new Date(isoString);
			return d.toLocaleString(undefined, {
				year: 'numeric',
				month: 'short',
				day: 'numeric',
				hour: '2-digit',
				minute: '2-digit',
				second: '2-digit',
				timeZoneName: 'short',
			});
		} catch {
			return isoString;
		}
	}

	private static escapeYaml(str: string): string {
		if (!str) return '';
		return str.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
	}

	private static escapeMarkdown(str: string): string {
		return str.replace(/\[/g, '\\[').replace(/\]/g, '\\]');
	}
}
