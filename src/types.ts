export interface BlueskyPluginSettings {
	identifier: string;
	serviceUrl: string;
	appPassword?: string;
	folderPosts: string;
	folderReplies: string;
	folderBookmarks: string;
	folderLikes: string;
	folderThreads: string;
	folderFeeds: string;
	folderListFeeds: string;
	syncLimit: number;
	autoSyncIntervalMinutes: number;
	defaultTags: string[];
	lastSyncTimestamp?: string;
	syncedUris: Record<string, string>; // uri -> filePath
}

export interface IBlueskyPlugin {
	settings: BlueskyPluginSettings;
	saveSettings(): Promise<void>;
	syncAll(): Promise<void>;
}

export const DEFAULT_SETTINGS: BlueskyPluginSettings = {
	identifier: '',
	serviceUrl: 'https://bsky.social',
	appPassword: '',
	folderPosts: 'Bluesky/Posts',
	folderReplies: 'Bluesky/Replies',
	folderBookmarks: 'Bluesky/Bookmarks',
	folderLikes: 'Bluesky/Likes',
	folderThreads: 'Bluesky/Threads',
	folderFeeds: 'Bluesky/Feeds',
	folderListFeeds: 'Bluesky/List Feeds',
	syncLimit: 50,
	autoSyncIntervalMinutes: 0, // 0 = disabled
	defaultTags: ['bluesky'],
	syncedUris: {},
};

export type PostType = 'post' | 'reply' | 'bookmark' | 'like' | 'thread';

export interface FormattedPostData {
	id: string;
	uri: string;
	type: PostType;
	authorName: string;
	authorHandle: string;
	authorDid: string;
	createdAt: string;
	syncedAt: string;
	replyToUri?: string;
	replyToAuthor?: string;
	replyToHandle?: string;
	text: string;
	mediaUrls: Array<{ url: string; alt?: string }>;
	quotePost?: {
		authorName: string;
		authorHandle: string;
		createdAt: string;
		text: string;
		uri: string;
	};
	externalCard?: {
		title: string;
		description: string;
		uri: string;
		thumb?: string;
	};
	tags: string[];
}

export interface ThreadPostItem {
	postIndex: number;
	id: string;
	uri: string;
	authorName: string;
	authorHandle: string;
	authorDid: string;
	createdAt: string;
	text: string;
	mediaUrls: Array<{ url: string; alt?: string }>;
	quotePost?: FormattedPostData['quotePost'];
	externalCard?: FormattedPostData['externalCard'];
	branchUrls?: string[];
}

export interface CompiledThread {
	rootUri: string;
	rootWebUrl: string;
	authorName: string;
	authorHandle: string;
	authorDid: string;
	firstPostDate: string;
	lastPostDate: string;
	postCount: number;
	posts: ThreadPostItem[];
	markdown: string;
}

export interface ActorSearchResult {
	did: string;
	handle: string;
	displayName?: string;
	avatar?: string;
	description?: string;
}

export interface ParsedBlueskyUrl {
	handleOrDid: string;
	rkey: string;
	originDomain: string;
}

