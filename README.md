# ZipPeek

**ZipPeek** is a Manifest V3 Chrome Extension that inspects the directory tree of remote `.zip` and **ZIP64** (>4 GB) archives and extracts individual files directly to disk using HTTP `Range` requests—without downloading the full archive.

All binary parsing and decompression (`DecompressionStream('deflate-raw')`) happen 100% locally in your browser.

---

## Key Features

- **Download Interception (`src/background/index.ts`)**: Listens to `chrome.downloads.onDeterminingFilename`, captures resolved `finalUrl`s (including temporary auth tokens from OneDrive/SharePoint or S3 presigned URLs), pauses/cancels the native download, and opens the ZipPeek viewer.
- **Context Menu**: Right-click any link and select **Peek inside ZIP**.
- **ZIP & ZIP64 Range Parser (`src/lib/zipRangeParser.ts`)**: Strictly typed `DataView` + `BigInt` parser supporting `HEAD` / `Range: bytes=0-0` probing, EOCD (`0x06054b50`), ZIP64 EOCD Locator (`0x07064b50`), ZIP64 EOCD Record (`0x06064b50`), Central Directory (`0x02014b50`), and ZIP64 Extended Information Extra Fields (`0x0001`).
- **Streaming Single-File Extractor (`src/lib/zipExtractor.ts`)**: Reads the 30-byte Local File Header (`0x04034b50`), streams only the compressed byte range, decompresses Stored (`0`) or Deflate (`8`) streams natively via `DecompressionStream('deflate-raw')`, and streams directly to disk via the File System Access API (`window.showSaveFilePicker`) with a Blob fallback.
- **Viewer & Quick Preview (`src/viewer/`)**: Virtualized collapsible folder tree with aggregated `BigInt` folder sizes, live network bytes counter, search/filter, extraction progress bars, and Quick Preview for `.txt`, `.json`, `.md`, `.csv`, `.png`, `.jpg`, `.webp`, `.svg` files under 5 MB.

---

## Setup & Local Testing

### 1. Install Dependencies
```bash
npm install
```

### 2. Run Typecheck & Unit Tests
```bash
npm run typecheck
npm test
```

### 3. Build the Extension
```bash
npm run build
```
This outputs the compiled Manifest V3 extension into the `dist/` directory.

### 4. Load Unpacked in Chrome
1. Open `chrome://extensions` in Google Chrome.
2. Enable **Developer mode** (top-right toggle).
3. Click **Load unpacked** and select the `dist/` folder inside this project.
4. Click the **ZipPeek** extension icon to configure auto-intercept thresholds, arm **Intercept next ZIP download**, or paste any direct HTTP Range-capable `.zip` URL.
