import { App, PluginSettingTab, Setting, Notice } from 'obsidian';
import { IBlueskyPlugin } from './types';
import { BlueskyService } from './services/bsky-service';
import { BlueskyFetchModal } from './views/fetch-modal';
import { BlueskyFeedModal } from './views/feed-modal';

export class BlueskySettingTab extends PluginSettingTab {
	plugin: IBlueskyPlugin;

	constructor(app: App, plugin: IBlueskyPlugin) {
		super(app, plugin as any);
		this.plugin = plugin;
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();

		const bannerEl = containerEl.createEl('div', { cls: 'bsky-llm-banner' });
		bannerEl.createEl('em', { text: 'Disclaimer: This entire plugin was created with the assistance of Large Language Models.' });

		containerEl.createEl('h2', { text: 'Bluesky Sync Settings' });

		// Account credentials
		new Setting(containerEl)
			.setName('Bluesky Handle / Identifier')
			.setDesc('Your Bluesky handle (e.g. yourname.bsky.social) or email.')
			.addText(text =>
				text
					.setPlaceholder('username.bsky.social')
					.setValue(this.plugin.settings.identifier)
					.onChange(async value => {
						this.plugin.settings.identifier = value.trim();
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName('App Password')
			.setDesc('Generate an App Password at Settings → Privacy and Security → App Passwords on bsky.app. (Only required for Bookmarks & Likes. For security, remember to delete/revoke the App Password on Bluesky after you finish syncing).')
			.addText(text => {
				text.inputEl.type = 'password';
				text
					.setPlaceholder('xxxx-xxxx-xxxx-xxxx')
					.setValue(this.plugin.settings.appPassword || '')
					.onChange(async value => {
						this.plugin.settings.appPassword = value.trim();
						await this.plugin.saveSettings();
					});
			});

		new Setting(containerEl)
			.setName('Service URL')
			.setDesc('Default is https://bsky.social. Change only if using a custom PDS.')
			.addText(text =>
				text
					.setPlaceholder('https://bsky.social')
					.setValue(this.plugin.settings.serviceUrl)
					.onChange(async value => {
						this.plugin.settings.serviceUrl = value.trim() || 'https://bsky.social';
						await this.plugin.saveSettings();
					})
			);

		// Test Connection Button
		new Setting(containerEl)
			.setName('Connection Test')
			.setDesc('Verify your handle and App Password with Bluesky.')
			.addButton(btn =>
				btn
					.setButtonText('Test Login')
					.setCta()
					.onClick(async () => {
						if (!this.plugin.settings.identifier || !this.plugin.settings.appPassword) {
							new Notice('Please provide both handle and App Password.');
							return;
						}
						btn.setDisabled(true);
						btn.setButtonText('Connecting...');
						try {
							const service = new BlueskyService(this.plugin.settings.serviceUrl);
							const success = await service.login(
								this.plugin.settings.identifier,
								this.plugin.settings.appPassword
							);
							if (success) {
								new Notice('Successfully connected to Bluesky!');
							} else {
								new Notice('Failed to authenticate with Bluesky.');
							}
						} catch (error: any) {
							new Notice(`Login failed: ${error.message || error}`);
						} finally {
							btn.setDisabled(false);
							btn.setButtonText('Test Login');
						}
					})
			);

		containerEl.createEl('h3', { text: 'Vault Storage Folders' });

		new Setting(containerEl)
			.setName('Posts Folder')
			.setDesc('Folder where your posts will be saved.')
			.addText(text =>
				text
					.setPlaceholder('Bluesky/Posts')
					.setValue(this.plugin.settings.folderPosts)
					.onChange(async value => {
						this.plugin.settings.folderPosts = value.trim() || 'Bluesky/Posts';
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName('Replies Folder')
			.setDesc('Folder where your replies will be saved.')
			.addText(text =>
				text
					.setPlaceholder('Bluesky/Replies')
					.setValue(this.plugin.settings.folderReplies)
					.onChange(async value => {
						this.plugin.settings.folderReplies = value.trim() || 'Bluesky/Replies';
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName('Bookmarks Folder')
			.setDesc('Folder where your bookmarked posts will be saved.')
			.addText(text =>
				text
					.setPlaceholder('Bluesky/Bookmarks')
					.setValue(this.plugin.settings.folderBookmarks)
					.onChange(async value => {
						this.plugin.settings.folderBookmarks = value.trim() || 'Bluesky/Bookmarks';
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName('Likes Folder')
			.setDesc('Folder where your liked posts will be saved.')
			.addText(text =>
				text
					.setPlaceholder('Bluesky/Likes')
					.setValue(this.plugin.settings.folderLikes)
					.onChange(async value => {
						this.plugin.settings.folderLikes = value.trim() || 'Bluesky/Likes';
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName('Threads Folder')
			.setDesc('Folder where compiled multi-post threads will be saved.')
			.addText(text =>
				text
					.setPlaceholder('Bluesky/Threads')
					.setValue(this.plugin.settings.folderThreads)
					.onChange(async value => {
						this.plugin.settings.folderThreads = value.trim() || 'Bluesky/Threads';
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName('Custom Feeds Folder')
			.setDesc('Folder where custom feed snapshot notes will be saved.')
			.addText(text =>
				text
					.setPlaceholder('Bluesky/Feeds')
					.setValue(this.plugin.settings.folderFeeds || 'Bluesky/Feeds')
					.onChange(async value => {
						this.plugin.settings.folderFeeds = value.trim() || 'Bluesky/Feeds';
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName('List Feeds Folder')
			.setDesc('Folder where curated list feed snapshot notes will be saved.')
			.addText(text =>
				text
					.setPlaceholder('Bluesky/List Feeds')
					.setValue(this.plugin.settings.folderListFeeds || 'Bluesky/List Feeds')
					.onChange(async value => {
						this.plugin.settings.folderListFeeds = value.trim() || 'Bluesky/List Feeds';
						await this.plugin.saveSettings();
					})
			);

		containerEl.createEl('h3', { text: 'Sync Options' });

		new Setting(containerEl)
			.setName('Fetch Limit')
			.setDesc('Maximum number of items to retrieve per category in each sync run.')
			.addSlider(slider =>
				slider
					.setLimits(10, 100, 10)
					.setValue(this.plugin.settings.syncLimit)
					.setDynamicTooltip()
					.onChange(async value => {
						this.plugin.settings.syncLimit = value;
						await this.plugin.saveSettings();
					})
			);

		// Manual Sync All Button
		new Setting(containerEl)
			.setName('Manual Sync')
			.setDesc('Fetch all posts, replies, bookmarks, and likes now.')
			.addButton(btn =>
				btn
					.setButtonText('Sync All Now')
					.setCta()
					.onClick(async () => {
						await this.plugin.syncAll();
					})
			);

		containerEl.createEl('h3', { text: 'Quick Fetch Tools' });

		new Setting(containerEl)
			.setName('Fetch Thread or User')
			.setDesc('Paste a post URL or search any user to download posts.')
			.addButton(btn =>
				btn
					.setButtonText('Thread / User Fetcher')
					.onClick(() => {
						const modal = new BlueskyFetchModal(this.app, this.plugin.settings);
						modal.open();
					})
			);

		new Setting(containerEl)
			.setName('Fetch Custom Feed or List')
			.setDesc('Paste a custom feed or list URL and save a snapshot note.')
			.addButton(btn =>
				btn
					.setButtonText('Feed / List Fetcher')
					.onClick(() => {
						const modal = new BlueskyFeedModal(this.app, this.plugin.settings);
						modal.open();
					})
			);
	}
}
