import { App, Modal } from 'obsidian';

export interface SyncStats {
	status: string;
	apiCalls: number;
	postsFetched: number;
	repliesFetched: number;
	bookmarksFetched: number;
	likesFetched: number;
	notesCreated: number;
	notesUpdated: number;
	isFinished: boolean;
	errorMessage?: string;
}

export class SyncProgressModal extends Modal {
	private stats: SyncStats = {
		status: 'Initializing...',
		apiCalls: 0,
		postsFetched: 0,
		repliesFetched: 0,
		bookmarksFetched: 0,
		likesFetched: 0,
		notesCreated: 0,
		notesUpdated: 0,
		isFinished: false,
	};

	private statusEl: HTMLElement;
	private apiCallsEl: HTMLElement;
	private postsEl: HTMLElement;
	private repliesEl: HTMLElement;
	private bookmarksEl: HTMLElement;
	private likesEl: HTMLElement;
	private notesCreatedEl: HTMLElement;
	private notesUpdatedEl: HTMLElement;
	private logContainerEl: HTMLElement;
	private closeBtnEl: HTMLButtonElement;

	constructor(app: App) {
		super(app);
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass('bsky-sync-modal');

		contentEl.createEl('h2', { text: 'Bluesky Real-Time Sync' });

		// Status header
		this.statusEl = contentEl.createEl('div', { cls: 'bsky-sync-status-header' });
		this.statusEl.setText(this.stats.status);

		// Grid stats container
		const grid = contentEl.createEl('div', { cls: 'bsky-stats-grid' });

		this.apiCallsEl = this.createStatBox(grid, 'API Calls', '0');
		this.postsEl = this.createStatBox(grid, 'Posts Fetched', '0');
		this.repliesEl = this.createStatBox(grid, 'Replies Fetched', '0');
		this.bookmarksEl = this.createStatBox(grid, 'Bookmarks', '0');
		this.likesEl = this.createStatBox(grid, 'Liked Posts', '0');
		this.notesCreatedEl = this.createStatBox(grid, 'New Notes', '0');
		this.notesUpdatedEl = this.createStatBox(grid, 'Updated Notes', '0');

		// Live log section
		contentEl.createEl('h4', { text: 'Live Activity Log', cls: 'bsky-log-title' });
		this.logContainerEl = contentEl.createEl('div', { cls: 'bsky-log-console' });

		// Close button
		const btnContainer = contentEl.createEl('div', { cls: 'bsky-modal-buttons' });
		this.closeBtnEl = btnContainer.createEl('button', { text: 'Cancel / Close' });
		this.closeBtnEl.onclick = () => this.close();
	}

	private createStatBox(parent: HTMLElement, label: string, initialVal: string): HTMLElement {
		const box = parent.createEl('div', { cls: 'bsky-stat-card' });
		box.createEl('div', { cls: 'bsky-stat-label', text: label });
		const val = box.createEl('div', { cls: 'bsky-stat-value', text: initialVal });
		return val;
	}

	update(statsUpdate: Partial<SyncStats>, logMessage?: string) {
		Object.assign(this.stats, statsUpdate);

		if (this.statusEl) {
			this.statusEl.setText(this.stats.status);
		}
		if (this.apiCallsEl) {
			this.apiCallsEl.setText(String(this.stats.apiCalls));
		}
		if (this.postsEl) {
			this.postsEl.setText(String(this.stats.postsFetched));
		}
		if (this.repliesEl) {
			this.repliesEl.setText(String(this.stats.repliesFetched));
		}
		if (this.bookmarksEl) {
			this.bookmarksEl.setText(String(this.stats.bookmarksFetched));
		}
		if (this.likesEl) {
			this.likesEl.setText(String(this.stats.likesFetched));
		}
		if (this.notesCreatedEl) {
			this.notesCreatedEl.setText(String(this.stats.notesCreated));
		}
		if (this.notesUpdatedEl) {
			this.notesUpdatedEl.setText(String(this.stats.notesUpdated));
		}

		if (logMessage && this.logContainerEl) {
			const time = new Date().toLocaleTimeString();
			const line = this.logContainerEl.createEl('div', { cls: 'bsky-log-line' });
			line.setText(`[${time}] ${logMessage}`);
			this.logContainerEl.scrollTop = this.logContainerEl.scrollHeight;
		}

		if (this.stats.isFinished && this.closeBtnEl) {
			this.closeBtnEl.setText('Close (Completed)');
			this.closeBtnEl.addClass('mod-cta');
		}
	}

	onClose() {
		const { contentEl } = this;
		contentEl.empty();
	}
}
