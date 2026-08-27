import { App, Modal, Setting, Notice } from 'obsidian';
import { BlueskyPluginSettings } from '../types';
import { FeedService } from '../services/feed-service';

export class BlueskyFeedModal extends Modal {
	private feedService: FeedService;
	private targetUrl: string = '';
	private maxPosts: number = 100;

	constructor(app: App, private settings: BlueskyPluginSettings) {
		super(app);
		this.feedService = new FeedService(app, settings);
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('bsky-fetch-modal');

		contentEl.createEl('h2', { text: 'Fetch Feed or List' });

		contentEl.createEl('p', {
			text: 'Fetch posts from any Custom Feed or Curated List and save them into a single file.',
			cls: 'bsky-help-text',
		});

		// 1. Feed / List URL Input
		new Setting(contentEl)
			.setName('Feed or List URL')
			.setDesc('e.g. https://bsky.app/profile/.../feed/... or https://bsky.app/profile/.../lists/...')
			.addText(text =>
				text
					.setPlaceholder('https://bsky.app/profile/...')
					.onChange(val => {
						this.targetUrl = val.trim();
					})
			);

		// 2. Post Limit Dropdown
		new Setting(contentEl)
			.setName('Post Limit')
			.setDesc('Number of posts to fetch (fetches 100 posts per page up to 1000 max).')
			.addDropdown(drop =>
				drop
					.addOption('50', '50 posts')
					.addOption('100', '100 posts (1 page)')
					.addOption('200', '200 posts (2 pages)')
					.addOption('500', '500 posts (5 pages)')
					.addOption('1000', '1000 posts (10 pages)')
					.setValue('100')
					.onChange(val => {
						this.maxPosts = parseInt(val, 10) || 100;
					})
			);

		// 3. Status & Action row
		const statusEl = contentEl.createEl('div', { cls: 'bsky-fetch-status' });
		let isCancelled = false;

		const actionSetting = new Setting(contentEl);

		let fetchBtnRef: any;
		let stopBtnRef: any;

		actionSetting
			.addButton(btn => {
				fetchBtnRef = btn;
				btn
					.setButtonText('Fetch Posts')
					.setCta()
					.onClick(async () => {
						if (!this.targetUrl) {
							new Notice('Please enter a Feed or List URL.');
							return;
						}

						const parsed = this.feedService.parseFeedTarget(this.targetUrl);
						if (!parsed) {
							new Notice('Invalid URL format. Please provide a Bluesky custom feed or list URL.');
							return;
						}

						isCancelled = false;
						fetchBtnRef.setDisabled(true);
						fetchBtnRef.setButtonText('Fetching...');
						stopBtnRef.buttonEl.style.display = 'inline-flex';
						statusEl.setText(`Connecting to ${parsed.kind === 'custom_feed' ? 'Custom Feed' : 'List Feed'}...`);

						try {
							const snapshot = await this.feedService.fetchFeedPosts(
								parsed,
								this.maxPosts,
								(count, page) => {
									statusEl.setText(`Retrieved ${count} posts (Page ${page})...`);
								},
								() => isCancelled
							);

							statusEl.setText(`Saving ${snapshot.postCount} posts to vault note...`);
							const result = await this.feedService.saveFeedSnapshot(snapshot);

							statusEl.setText(`Saved snapshot (${snapshot.postCount} posts): ${result.filePath}`);
							new Notice(`Saved snapshot to ${result.filePath}`);

							const leaf = this.app.workspace.getLeaf(false);
							if (leaf && result.file) {
								await leaf.openFile(result.file);
							}
						} catch (error: any) {
							console.error('Feed fetch error:', error);
							statusEl.setText(`Error: ${error.message || error}`);
							new Notice(`Failed to fetch feed: ${error.message || error}`);
						} finally {
							fetchBtnRef.setDisabled(false);
							fetchBtnRef.setButtonText('Fetch Posts');
							stopBtnRef.buttonEl.style.display = 'none';
						}
					});
			})
			.addButton(btn => {
				stopBtnRef = btn;
				btn
					.setButtonText('Stop & Save Fetched')
					.setWarning()
					.onClick(() => {
						isCancelled = true;
						statusEl.setText('Stopping and finalizing fetched posts note...');
						btn.setDisabled(true);
					});
				btn.buttonEl.style.display = 'none';
			});
	}

	onClose() {
		const { contentEl } = this;
		contentEl.empty();
	}
}
