import { App, Modal, Setting, Notice } from 'obsidian';
import { BlueskyPluginSettings, ActorSearchResult, FormattedPostData } from '../types';
import { ThreadService } from '../services/thread-service';
import { ActorService } from '../services/actor-service';
import { BlueskyService } from '../services/bsky-service';
import { VaultService } from '../services/vault-service';

export class BlueskyFetchModal extends Modal {
	private settings: BlueskyPluginSettings;
	private actorService: ActorService;
	private threadService: ThreadService;
	private selectedActor: ActorSearchResult | null = null;
	private searchDebounceTimer: any = null;

	constructor(app: App, settings: BlueskyPluginSettings) {
		super(app);
		this.settings = settings;
		this.actorService = new ActorService();
		this.threadService = new ThreadService(app, settings);
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('bsky-fetch-modal');

		contentEl.createEl('h2', { text: 'Get more content here!' });

		// SECTION 1: THREAD FETCHER
		this.buildThreadSection(contentEl);

		// SECTION 2: ACTOR SEARCH & POST FETCHER
		this.buildActorSearchSection(contentEl);
	}

	/**
	 * Builds the Thread URL Input & Fetcher UI
	 */
	private buildThreadSection(container: HTMLElement) {
		container.createEl('h3', { text: 'Fetch entire thread' });
		container.createEl('p', {
			text: 'Paste any post URL (bsky.app, mu.social, etc.) to download the full thread.',
			cls: 'bsky-help-text',
		});

		let inputUrl = '';
		let isThreadCancelled = false;

		const statusEl = container.createEl('div', { cls: 'bsky-fetch-status' });

		const urlSetting = new Setting(container)
			.setName('Post URL')
			.setDesc('e.g. https://bsky.app/profile/.../post/...')
			.addText(text =>
				text
					.setPlaceholder('https://bsky.app/profile/...')
					.onChange(val => { inputUrl = val.trim(); })
			);

		let fetchThreadBtnRef: any;
		let stopThreadBtnRef: any;

		urlSetting
			.addButton(btn => {
				fetchThreadBtnRef = btn;
				btn
					.setButtonText('Fetch Thread')
					.setCta()
					.onClick(async () => {
						if (!inputUrl) {
							new Notice('Please enter a Bluesky post URL.');
							return;
						}

						isThreadCancelled = false;
						fetchThreadBtnRef.setDisabled(true);
						fetchThreadBtnRef.setButtonText('Fetching Thread...');
						stopThreadBtnRef.buttonEl.style.display = 'inline-flex';
						statusEl.setText('Connecting and traversing thread sequence...');

						try {
							const compiled = await this.threadService.fetchAndCompileThread(
								inputUrl,
								(msg, count) => {
									statusEl.setText(`${msg} (${count} posts)`);
								},
								() => isThreadCancelled
							);

							statusEl.setText(`Writing ${compiled.postCount} posts into vault...`);
							const result = await this.threadService.saveThreadNote(compiled);

							statusEl.setText(`Saved thread (${compiled.postCount} posts): ${result.filePath}`);
							new Notice(`Saved thread note to ${result.filePath}`);

							const leaf = this.app.workspace.getLeaf(false);
							if (leaf && result.file) {
								await leaf.openFile(result.file);
							}
						} catch (error: any) {
							console.error('Thread fetch error:', error);
							statusEl.setText(`Error: ${error.message || error}`);
							new Notice(`Failed to fetch thread: ${error.message || error}`);
						} finally {
							fetchThreadBtnRef.setDisabled(false);
							fetchThreadBtnRef.setButtonText('Fetch Thread');
							stopThreadBtnRef.buttonEl.style.display = 'none';
						}
					});
			})
			.addButton(btn => {
				stopThreadBtnRef = btn;
				btn
					.setButtonText('Stop & Save Fetched')
					.setWarning()
					.onClick(() => {
						isThreadCancelled = true;
						statusEl.setText('Stopping and finalizing fetched posts...');
						btn.setDisabled(true);
					});
				btn.buttonEl.style.display = 'none';
			});
	}

	/**
	 * Builds the Actor Search (searchActors) & Profile Post Fetcher UI
	 */
	private buildActorSearchSection(container: HTMLElement) {
		container.createEl('h3', { text: 'Search user and fetch posts' });
		container.createEl('p', {
			text: 'Search users by name or handle to fetch their posts.',
			cls: 'bsky-help-text',
		});

		let searchInputEl: HTMLInputElement;

		const searchSetting = new Setting(container)
			.setName('Search Users')
			.setDesc('Type a display name or handle (e.g. bsky.app, alice)...')
			.addText(text => {
				searchInputEl = text.inputEl;
				text
					.setPlaceholder('Search handle or name...')
					.onChange(query => {
						if (this.searchDebounceTimer) clearTimeout(this.searchDebounceTimer);
						this.searchDebounceTimer = setTimeout(async () => {
							const trimmed = query.trim();
							if (!trimmed) {
								searchResultsContainer.empty();
								return;
							}
							searchResultsContainer.empty();
							searchResultsContainer.createEl('div', { text: 'Searching...', cls: 'bsky-help-text' });

							try {
								const results = await this.actorService.searchActors(trimmed, 8);
								searchResultsContainer.empty();

								if (results.length === 0) {
									searchResultsContainer.createEl('div', { text: 'No users found.', cls: 'bsky-help-text' });
									return;
								}

								for (const actor of results) {
									const itemEl = searchResultsContainer.createEl('div', { cls: 'bsky-actor-card' });
									const infoEl = itemEl.createEl('div', { cls: 'bsky-actor-info' });
									infoEl.createEl('div', { cls: 'bsky-actor-name', text: actor.displayName || actor.handle });
									infoEl.createEl('div', { cls: 'bsky-actor-handle', text: `@${actor.handle}` });

									itemEl.onclick = () => {
										this.selectedActor = actor;
										searchResultsContainer.empty();
										if (searchInputEl) {
											searchInputEl.value = actor.handle;
										}
										this.renderSelectedActor(
											selectedUserContainer,
											userActionsContainer,
											actorStatusEl,
											actor
										);
									};
								}
							} catch (e: any) {
								console.error('Search error:', e);
								searchResultsContainer.empty();
								searchResultsContainer.createEl('div', { text: 'Search failed. Please try again.', cls: 'bsky-help-text' });
							}
						}, 200);
					});
			});

		const searchResultsContainer = container.createEl('div', { cls: 'bsky-search-results' });
		const selectedUserContainer = container.createEl('div', { cls: 'bsky-selected-user' });
		const userActionsContainer = container.createEl('div', { cls: 'bsky-user-actions' });
		const actorStatusEl = container.createEl('div', { cls: 'bsky-fetch-status' });
	}

	private renderSelectedActor(
		userContainer: HTMLElement,
		actionsContainer: HTMLElement,
		statusEl: HTMLElement,
		actor: ActorSearchResult
	) {
		userContainer.empty();
		actionsContainer.empty();
		statusEl.empty();

		let isActorCancelled = false;

		// Clean confirmation banner without complex avatars
		const card = userContainer.createEl('div', { cls: 'bsky-selected-card-simple' });
		card.createEl('div', { cls: 'bsky-actor-name-lg', text: actor.displayName || actor.handle });
		card.createEl('div', { cls: 'bsky-actor-handle-lg', text: `@${actor.handle}` });

		let stopBtnRef: any;
		let fetchPostsBtnRef: any;
		let fetchRepliesBtnRef: any;

		// Action buttons
		new Setting(actionsContainer)
			.setName(`Fetch for @${actor.handle}`)
			.setDesc(`Saves to folder: Bluesky/Users/${actor.handle}/`)
			.addButton(btn => {
				fetchPostsBtnRef = btn;
				btn
					.setButtonText('Fetch Posts')
					.setCta()
					.onClick(async () => {
						isActorCancelled = false;
						fetchPostsBtnRef.setDisabled(true);
						fetchRepliesBtnRef.setDisabled(true);
						stopBtnRef.buttonEl.style.display = 'inline-flex';
						await this.fetchActorData(actor.handle, 'post', statusEl, () => isActorCancelled);
						fetchPostsBtnRef.setDisabled(false);
						fetchRepliesBtnRef.setDisabled(false);
						stopBtnRef.buttonEl.style.display = 'none';
					});
			})
			.addButton(btn => {
				fetchRepliesBtnRef = btn;
				btn
					.setButtonText('Fetch Replies')
					.onClick(async () => {
						isActorCancelled = false;
						fetchPostsBtnRef.setDisabled(true);
						fetchRepliesBtnRef.setDisabled(true);
						stopBtnRef.buttonEl.style.display = 'inline-flex';
						await this.fetchActorData(actor.handle, 'reply', statusEl, () => isActorCancelled);
						fetchPostsBtnRef.setDisabled(false);
						fetchRepliesBtnRef.setDisabled(false);
						stopBtnRef.buttonEl.style.display = 'none';
					});
			})
			.addButton(btn => {
				stopBtnRef = btn;
				btn
					.setButtonText('Stop Fetching')
					.setWarning()
					.onClick(() => {
						isActorCancelled = true;
						statusEl.setText('Stopping fetch...');
						btn.setDisabled(true);
					});
				btn.buttonEl.style.display = 'none';
			});
	}

	private async fetchActorData(
		handle: string,
		type: 'post' | 'reply',
		statusEl: HTMLElement,
		isCancelled?: () => boolean
	) {
		const cleanHandle = handle.replace(/^@/, '');
		const userFolder = `Bluesky/Users/${cleanHandle}/${type === 'post' ? 'Posts' : 'Replies'}`;

		statusEl.setText(`Connecting and fetching ${type}s for @${cleanHandle}...`);

		try {
			const bskyService = new BlueskyService();
			const vaultService = new VaultService(this.app, this.settings);

			let totalCreated = 0;
			let totalUpdated = 0;
			let totalRetrieved = 0;

			// High-performance batch saving
			const onBatch = async (items: FormattedPostData[], batchNum: number) => {
				totalRetrieved += items.length;
				statusEl.setText(`Batch ${batchNum}: Saving ${totalRetrieved} ${type}s into ${userFolder}...`);

				const res = await vaultService.savePostsBatch(items, userFolder);
				totalCreated += res.created;
				totalUpdated += res.updated;
			};

			if (type === 'post') {
				await bskyService.fetchAuthoredPostsStreaming(cleanHandle, 0, onBatch, isCancelled);
			} else {
				await bskyService.fetchAuthoredRepliesStreaming(cleanHandle, 0, onBatch, isCancelled);
			}

			statusEl.setText(`Complete! Saved ${totalRetrieved} ${type}s (${totalCreated} new, ${totalUpdated} updated) in "${userFolder}"`);
			new Notice(`Saved ${totalRetrieved} ${type}s for @${cleanHandle} in ${userFolder}`);
		} catch (e: any) {
			console.error(`Error fetching ${type}s for actor:`, e);
			statusEl.setText(`Error: ${e.message || e}`);
			new Notice(`Failed to fetch ${type}s: ${e.message || e}`);
		}
	}

	onClose() {
		const { contentEl } = this;
		contentEl.empty();
	}
}
