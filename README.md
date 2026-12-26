# OSS Browser

An independent, third-party desktop client for Alibaba Cloud Object Storage Service (OSS), built with Tauri 2, Rust, Vue 3, and TypeScript.

This project is inspired by [Alibaba OSS Browser](https://github.com/aliyun/oss-browser) and is not an official Alibaba Cloud product.

## Features

- AccessKey and STS login
- Saved credentials protected by Windows DPAPI or AES-256-GCM with a macOS or Linux keyring key
- Bucket, folder, and object creation, upload, download, copy, move, delete, and permission management
- Direct navigation with `oss://bucket/path/` addresses
- Per-account home locations and favorites
- List and grid views with image thumbnails and file-type icons
- Preview support for images, video, audio, PDF, Office, and text files
- Temporary URLs, custom domains, image processing, and video frame extraction
- CDN cache refresh, RAM user and AccessKey management, and multipart upload management
- Simplified Chinese, Traditional Chinese, English, Japanese, and Korean interface languages
- Light, dark, and system appearance modes

## Install with Homebrew

Add this repository as a custom Tap, then install OSS Browser:

```bash
brew tap yulin96/apps https://github.com/yulin96/oss-browser.git
brew install --cask yulin96/apps/oss-browser
```

The Cask selects the ARM64 or Intel package automatically, follows the latest GitHub Release, and
removes the quarantine attribute from the installed OSS Browser application.

Update OSS Browser through Homebrew:

```bash
brew update
brew upgrade --cask yulin96/apps/oss-browser
```

Ordinary `brew upgrade` also includes OSS Browser alongside your other installed software.

Uninstall it while keeping local application data:

```bash
brew uninstall --cask yulin96/apps/oss-browser
```

Use `brew uninstall --cask --zap yulin96/apps/oss-browser` only when you also want to delete
local settings, saved accounts, and transfer checkpoints.

## Development

Requirements:

- Node.js 24
- pnpm 11
- Stable Rust and the [Tauri desktop prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform
- Linux requires Secret Service and the D-Bus development headers for keyring support.

Install dependencies:

```bash
pnpm install
```

Start the development application:

```bash
pnpm dev
```

Run checks:

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm test:rust
pnpm exec playwright install chromium --only-shell
pnpm test:renderer
```

## Desktop architecture

The Vue WebView uses a typed API in `src/renderer/src/desktop.ts`. The Rust host in
`src-tauri` manages the main window, native dialogs, clipboard, file access, updates and encrypted profiles.
It signs OSS V4 and RAM, STS and CDN OpenAPI requests directly in Rust. Transfers stream through a shared
HTTP client, with per-account checkpoints for multipart uploads and ranged downloads. PDF and font previews use temporary loopback URLs. Text previews require valid UTF-8 and are limited to 5 MiB. Dropping files onto the main window uploads to the current folder.

For a CNAME or custom endpoint, enter the bucket region (for example, `cn-shanghai`) when it cannot
be inferred from the hostname. The default is `cn-hangzhou`. Private share links last up to seven days with a long-term key. STS links last up to 12 hours and expire when the session ends.

## Local Packaging

Use `pnpm build` on a native machine matching the target architecture. Node.js is only needed for development and build tooling.
Tauri writes installers to `src-tauri/target/release/bundle`. The web output alone cannot run the app.

## Automated GitHub Releases

The workflow in [`.github/workflows/release.yml`](.github/workflows/release.yml) runs when a version tag matching `v*` is pushed. It builds:

- macOS ARM64 DMG and ZIP for Apple Silicon
- macOS x64 DMG and ZIP for Intel Macs
- Windows x64 NSIS installer and portable ZIP archive
- Linux x64 AppImage and DEB packages

After every platform finishes successfully, the workflow creates a GitHub Release and uploads all packages to it.
Installers and update manifests are hosted only on the public GitHub Releases page; releases no longer
require OSS variables or credentials. New releases become public after their files have been uploaded.
For signed Windows and Linux AppImage updates, set the GitHub repository variable
`TAURI_UPDATER_PUBLIC_KEY` and secrets `TAURI_SIGNING_PRIVATE_KEY` and
`TAURI_SIGNING_PRIVATE_KEY_PASSWORD`. The release job combines both signatures into
`latest.json`. The app verifies the downloaded package before offering installation.
Builds without an updater key and Linux DEB installs open GitHub for manual updates.
macOS always opens the matching GitHub DMG in the browser.

Older versions configured to check OSS must be upgraded manually once to switch to the GitHub update
source.

Add user-facing changes to the `未发布` section at the top of
[`release-notes.md`](release-notes.md), then publish with one of:

```bash
pnpm release:patch
pnpm release:minor
pnpm release:major
pnpm release 0.6.0
```

The command updates `package.json`, archives the `未发布` section (including when it is empty), runs
type checking, lint, and tests, commits the version, creates an annotated tag, and atomically pushes
the `main` branch and tag. The release workflow extracts only that version for the in-app changelog,
update metadata, and GitHub Release.

### Signing notice

macOS packages use Ad-hoc signing rather than Apple Developer ID signing and notarization. macOS
Gatekeeper and Windows SmartScreen may still warn users when opening downloaded packages directly.

On macOS, you might see a warning stating `“OSS Browser.app” is damaged and cannot be opened`. You can bypass this by removing the quarantine attribute. Open your terminal and run:

```bash
sudo xattr -r -d com.apple.quarantine /Applications/OSS\ Browser.app
```

The Homebrew Cask performs this quarantine removal for its own installation automatically.

The Homebrew Cask pins a version, its versioned DMG downloads, and a SHA-256 checksum for each
architecture. Ordinary `brew upgrade` can update the app without `--greedy-latest`. The release
workflow computes checksums from the actual packages and, after the GitHub Release is public,
automatically commits the updated `Casks/oss-browser.rb` to `main`. No manual Cask or script changes
are needed for subsequent releases; pull the automated commit before starting local development.

The workflow also keeps the stable `oss-browser-latest-arm64.dmg` and
`oss-browser-latest-x64.dmg` aliases for users with the old Cask.

## Local Data and Permissions

When upgrading from the Electron client, install the Tauri version manually and sign in again. Previous credentials, favorites, preferences and transfer checkpoints remain in the old data directory. They are not imported automatically.

On Windows, new and updated credentials use DPAPI under the current Windows user. Earlier Tauri profiles remain readable if their original keyring key is available. If a profile is marked “Sign in again”, re-enter your connection details and enable “Remember sign-in” to replace that account's saved credentials. Development and installed builds use separate profile stores.

Saved credentials are encrypted with the operating system's secure storage. The application also stores account-specific home locations, favorites, display settings, and transfer checkpoints locally. The transfer list lasts for the current session.

On macOS, application data is stored under:

```text
~/Library/Application Support/com.yulin96.ossbrowser
```

Listing custom Bucket domains requires `oss:ListCname`. CDN refresh requires `cdn:RefreshObjectCaches` and may generate origin traffic.

## Application Icons

- Runtime icon: `resources/icon.png`
- macOS package icon: `build/icon.icns`

## Acknowledgements

Inspired by [Alibaba OSS Browser](https://github.com/aliyun/oss-browser).

## License

Licensed under the [MIT License](LICENSE).
