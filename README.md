# AT Proto Sync for Obsidian

An Obsidian plugin to fetch and sync Bluesky / AT Protocol posts, replies, threads, custom feeds, list feeds, bookmarks, and likes as structured Markdown notes.

> *Disclaimer: This entire plugin was created with the assistance of Large Language Models.*

> [!important]
> **Security & App Passwords**:
> - Never use your main Bluesky account password. Always generate a disposable **App Password** from [bsky.app/settings/app-passwords](https://bsky.app/settings/app-passwords).
> - If entered, your App Password is saved locally inside your vault at `.obsidian/plugins/obsidian-atproto-sync/data.json`.
> - **Recommendation**: Public posts, replies, threads, feeds, lists, and user searches require **no password at all**. You only need an App Password to sync private bookmarks or likes, and you can delete or revoke it after use.

---

## Features

- **Sync Personal Content**: Sync your authored posts and replies (public / unauthenticated) or bookmarks and likes (authenticated via App Password).
- **Thread Fetcher**: Paste any post URL from any AT Protocol client (`bsky.app`, `deck.blue`, `mu.social`, `blacksky.community`, etc.) to compile and save the entire multi-post thread into a clean note.
- **Feed & List Snapshots**: Download posts from custom feeds or curated lists with 100-post cursor pagination (up to 1,000 posts) saved into a single consolidated reading file.
- **User Search & Bulk Fetch**: Search any user by handle or display name and download their public posts or replies into dedicated folders.
- **Structured Properties**: All synced notes include native YAML frontmatter (`id`, `uri`, `author_name`, `author_handle`, `created_at`, `synced_at`, `tags`).
- **Rich Embeds & Facets**: Automatically formats `@mentions`, `#tags`, links, external link cards, and full-resolution media images.

---

## Installation

### Option A: Clone directly into your Obsidian Vault

1. Open a terminal and navigate to your vault's plugin directory:
   ```bash
   cd /path/to/your/vault/.obsidian/plugins/
   ```
2. Clone the repository:
   ```bash
   git clone https://github.com/romiojoseph/obsidian-atproto-sync.git
   cd obsidian-atproto-sync
   ```
3. Install dependencies and build the plugin:
   ```bash
   npm install
   npm run build
   ```
4. In Obsidian, go to **Settings** → **Community plugins**, click **Reload plugins**, and enable **AT Proto Sync**.

---

### Option B: Manual copy of built files

If you cloned the repo elsewhere, build it and copy the 3 required files into your vault:

```bash
npm install
npm run build
```

Copy the following files into `<YourVault>/.obsidian/plugins/obsidian-atproto-sync/`:
- `manifest.json`
- `main.js`
- `styles.css`