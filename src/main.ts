import { Plugin, Notice } from 'obsidian';
import { BlueskyPluginSettings, DEFAULT_SETTINGS, PostType, FormattedPostData } from './types';
import { BlueskySettingTab } from './settings';
import { BlueskyService } from './services/bsky-service';
import { VaultService } from './services/vault-service';
import { SyncProgressModal } from './views/sync-modal';
import { BlueskyFetchModal } from './views/fetch-modal';
import { BlueskyFeedModal } from './views/feed-modal';

export default class BlueskyPlugin extends Plugin {
	settings: BlueskyPluginSettings;
	private statusBarEl: HTMLElement;
	private isSyncing = false;

	async onload() {
		await this.loadSettings();

		// Add Ribbon Icon
		this.addRibbonIcon('cloud', 'Bluesky Sync', async () => {
			await this.syncAll();
		});

		// Add Status Bar Item
		this.statusBarEl = this.addStatusBarItem();
		this.updateStatusBar('Idle');

		// Add Commands to Obsidian Command Palette
		this.addCommand({
			id: 'bsky-sync-all',
			name: 'Sync all (Posts, Replies, Bookmarks, Likes)',
			callback: async () => {
				await this.syncAll();
			},
		});

		this.addCommand({
			id: 'bsky-sync-posts',
			name: 'Sync authored posts (Public)',
			callback: async () => {
				await this.syncCategory('post');
			},
		});

		this.addCommand({
			id: 'bsky-sync-replies',
			name: 'Sync authored replies (Public)',
			callback: async () => {
				await this.syncCategory('reply');
			},
		});

		this.addCommand({
			id: 'bsky-sync-bookmarks',
			name: 'Sync bookmarked posts (Requires Login)',
			callback: async () => {
				await this.syncCategory('bookmark');
			},
		});

		this.addCommand({
			id: 'bsky-sync-likes',
			name: 'Sync liked posts (Requires Login)',
			callback: async () => {
				await this.syncCategory('like');
			},
		});

		this.addCommand({
			id: 'bsky-fetch-thread-modal',
			name: 'Fetch Thread from URL / Search Users',
			callback: () => {
				new BlueskyFetchModal(this.app, this.settings).open();
			},
		});

		this.addCommand({
			id: 'bsky-fetch-feed-modal',
			name: 'Fetch Custom Feed / List Feed Snapshot',
			callback: () => {
				new BlueskyFeedModal(this.app, this.settings).open();
			},
		});

		// Register Settings Tab
		this.addSettingTab(new BlueskySettingTab(this.app, this));
	}

	onunload() {
		this.updateStatusBar('');
	}

	async loadSettings() {
		this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}

	private updateStatusBar(status: string) {
		if (this.statusBarEl) {
			this.statusBarEl.setText(status ? `Bluesky: ${status}` : '');
		}
	}

	/**
	 * Syncs all categories with real-time UI tracking modal and live counters.
	 */
	async syncAll() {
		if (this.isSyncing) {
			new Notice('Bluesky sync is already running...');
			return;
		}

		if (!this.settings.identifier) {
			new Notice('Please configure your Bluesky Handle in settings first.');
			return;
		}

		this.isSyncing = true;
		const modal = new SyncProgressModal(this.app);
		modal.open();
		modal.update({ status: 'Starting sync...' }, 'Initiating Bluesky sync sequence...');

		let totalNew = 0;
		let totalUpdated = 0;
		let postsCount = 0;
		let repliesCount = 0;
		let bookmarksCount = 0;
		let likesCount = 0;

		try {
			const bskyService = new BlueskyService(this.settings.serviceUrl);
			let isAuthenticated = false;

			if (this.settings.appPassword) {
				modal.update({ status: 'Authenticating...' }, `Logging in as @${this.settings.identifier}...`);
				try {
					isAuthenticated = await bskyService.login(this.settings.identifier, this.settings.appPassword);
					if (isAuthenticated) {
						modal.update({ apiCalls: bskyService.apiCallCount }, 'Login successful.');
					}
				} catch (e: any) {
					modal.update({ apiCalls: bskyService.apiCallCount }, `Login failed (${e.message}). Will sync public posts only.`);
				}
			} else {
				modal.update({}, 'No App Password configured. Running public sync.');
			}

			const vaultService = new VaultService(this.app, this.settings);
			const limit = this.settings.syncLimit || 50;

			modal.update({ status: 'Fetching categories in parallel...' }, 'Initiating concurrent ATProto queries...');
			this.updateStatusBar(`Syncing [API: ${bskyService.apiCallCount}]`);

			// Concurrent tasks array
			const syncTasks: Promise<void>[] = [];

			// 1. Authored Posts Task
			syncTasks.push((async () => {
				try {
					const posts = await bskyService.fetchAuthoredPosts(this.settings.identifier, limit);
					postsCount = posts.length;
					const res = await vaultService.savePostsBatch(posts);
					totalNew += res.created;
					totalUpdated += res.updated;
					modal.update({ postsFetched: postsCount, apiCalls: bskyService.apiCallCount, notesCreated: totalNew, notesUpdated: totalUpdated }, `Retrieved ${postsCount} authored posts.`);
				} catch (err: any) {
					modal.update({ apiCalls: bskyService.apiCallCount }, `Posts error: ${err.message}`);
				}
			})());

			// 2. Authored Replies Task
			syncTasks.push((async () => {
				try {
					const replies = await bskyService.fetchAuthoredReplies(this.settings.identifier, limit);
					repliesCount = replies.length;
					const res = await vaultService.savePostsBatch(replies);
					totalNew += res.created;
					totalUpdated += res.updated;
					modal.update({ repliesFetched: repliesCount, apiCalls: bskyService.apiCallCount, notesCreated: totalNew, notesUpdated: totalUpdated }, `Retrieved ${repliesCount} replies.`);
				} catch (err: any) {
					modal.update({ apiCalls: bskyService.apiCallCount }, `Replies error: ${err.message}`);
				}
			})());

			// 3. Bookmarks Task (if authenticated)
			if (isAuthenticated) {
				syncTasks.push((async () => {
					try {
						const bookmarks = await bskyService.fetchBookmarks(limit);
						bookmarksCount = bookmarks.length;
						const res = await vaultService.savePostsBatch(bookmarks);
						totalNew += res.created;
						totalUpdated += res.updated;
						modal.update({ bookmarksFetched: bookmarksCount, apiCalls: bskyService.apiCallCount, notesCreated: totalNew, notesUpdated: totalUpdated }, `Retrieved ${bookmarksCount} bookmarks.`);
					} catch (err: any) {
						modal.update({ apiCalls: bskyService.apiCallCount }, `Bookmarks error: ${err.message}`);
					}
				})());

				// 4. Liked Posts Task (if authenticated)
				syncTasks.push((async () => {
					try {
						const likes = await bskyService.fetchLikedPosts(this.settings.identifier, limit);
						likesCount = likes.length;
						const res = await vaultService.savePostsBatch(likes);
						totalNew += res.created;
						totalUpdated += res.updated;
						modal.update({ likesFetched: likesCount, apiCalls: bskyService.apiCallCount, notesCreated: totalNew, notesUpdated: totalUpdated }, `Retrieved ${likesCount} liked posts.`);
					} catch (err: any) {
						modal.update({ apiCalls: bskyService.apiCallCount }, `Likes error: ${err.message}`);
					}
				})());
			}

			// Await all concurrent tasks
			await Promise.all(syncTasks);

			this.settings.lastSyncTimestamp = new Date().toISOString();
			await this.saveSettings();

			modal.update({
				status: 'Sync Complete',
				isFinished: true,
				apiCalls: bskyService.apiCallCount,
			}, `Finished: Created ${totalNew} new notes, updated ${totalUpdated} notes across ${bskyService.apiCallCount} API calls.`);

			this.updateStatusBar(`Done (${totalNew} new, ${totalUpdated} upd)`);
			new Notice(`Bluesky Sync Complete!\n${totalNew} new notes, ${totalUpdated} updated.`);
		} catch (error: any) {
			console.error('Bluesky sync error:', error);
			modal.update({
				status: 'Sync Failed',
				isFinished: true,
				errorMessage: error.message || String(error),
			}, `Error: ${error.message || error}`);
			this.updateStatusBar('Error');
		} finally {
			this.isSyncing = false;
		}
	}

	/**
	 * Syncs a single category with live progress modal.
	 */
	async syncCategory(type: PostType) {
		if (this.isSyncing) {
			new Notice('Bluesky sync is already running...');
			return;
		}

		if (!this.settings.identifier) {
			new Notice('Please configure your Bluesky Handle in settings first.');
			return;
		}

		if ((type === 'bookmark' || type === 'like') && !this.settings.appPassword) {
			new Notice(`Syncing ${type}s requires an App Password. Please set it in settings.`);
			return;
		}

		this.isSyncing = true;
		const modal = new SyncProgressModal(this.app);
		modal.open();
		modal.update({ status: `Syncing ${type.toUpperCase()}...` }, `Starting ${type} sync...`);

		try {
			const bskyService = new BlueskyService(this.settings.serviceUrl);
			if (this.settings.appPassword) {
				await bskyService.login(this.settings.identifier, this.settings.appPassword);
			}

			const vaultService = new VaultService(this.app, this.settings);
			const limit = this.settings.syncLimit || 50;

			let items: FormattedPostData[] = [];
			modal.update({ status: `Fetching ${type}...` }, `Making API call to fetch ${type}s...`);

			switch (type) {
				case 'post':
					items = await bskyService.fetchAuthoredPosts(this.settings.identifier, limit);
					modal.update({ postsFetched: items.length, apiCalls: bskyService.apiCallCount });
					break;
				case 'reply':
					items = await bskyService.fetchAuthoredReplies(this.settings.identifier, limit);
					modal.update({ repliesFetched: items.length, apiCalls: bskyService.apiCallCount });
					break;
				case 'bookmark':
					items = await bskyService.fetchBookmarks(limit);
					modal.update({ bookmarksFetched: items.length, apiCalls: bskyService.apiCallCount });
					break;
				case 'like':
					items = await bskyService.fetchLikedPosts(this.settings.identifier, limit);
					modal.update({ likesFetched: items.length, apiCalls: bskyService.apiCallCount });
					break;
			}

			let newCount = 0;
			let updateCount = 0;

			modal.update({}, `Saving ${items.length} items to Obsidian vault...`);

			for (const item of items) {
				const res = await vaultService.savePost(item);
				if (res.isNew) newCount++; else updateCount++;
				modal.update({ notesCreated: newCount, notesUpdated: updateCount });
			}

			await this.saveSettings();

			modal.update({
				status: 'Sync Complete',
				isFinished: true,
				apiCalls: bskyService.apiCallCount,
			}, `Done: ${newCount} created, ${updateCount} updated.`);

			this.updateStatusBar(`Done (${newCount} new)`);
		} catch (error: any) {
			console.error(`Bluesky sync error (${type}):`, error);
			modal.update({
				status: 'Sync Failed',
				isFinished: true,
				errorMessage: error.message || String(error),
			}, `Error: ${error.message || error}`);
			this.updateStatusBar('Error');
		} finally {
			this.isSyncing = false;
		}
	}
}
