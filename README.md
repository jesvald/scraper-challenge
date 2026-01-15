#  OEFA Document Scraper

##  Features

-  **TypeScript Implementation**: Fully typed, maintainable code
-  **No Browser Automation**: Uses HTTP requests (`axios`) and HTML parsing (`cheerio`)
-  **429 Error Handling**: Exponential backoff retry mechanism for rate limiting
-  **Failed Download Tracking**: Logs all failed downloads with error details
-  **Full Pagination Support**: Navigates through all pages using PrimeFaces AJAX
-  **Structured Data Export**: Exports metadata to JSON and CSV formats
-  **Progress Logging**: Real-time progress updates and statistics
-  **PDF Validation**: Verifies PDF integrity using magic bytes
-  **Configurable Delays**: Prevents server overload with customizable delays
-  **Comprehensive Statistics**: Detailed execution summary with success rates

##  Installation

### Prerequisites

- Node.js (v14 or higher)
- npm or yarn

### Setup

1. **Clone the repository**:
   ```bash
   git clone <repository-url>
   cd scraper-challenge
   ```

2. **Install dependencies**:
   ```bash
   npm install
   ```

3. **Build the project** (optional):
   ```bash
   npm run build
   ```

##  Usage

### Basic Usage

Run the scraper to download all documents:

```bash
npm start
```

### Running with ts-node

```bash
npx ts-node src/scraper.ts
```

### Advanced Usage

Edit the `main()` function in `src/scraper.ts` to customize scraping options:

```typescript
// Download all documents with custom options
await scraper.downloadAll({
    maxPages: 10,                   // Limit to first 10 pages
    delayBetweenDownloads: 2000,    // 2 seconds between downloads
    exportMetadata: true,            // Export JSON and CSV
});

// Download everything (all pages)
await scraper.downloadAll({
    maxPages: Infinity,              // No page limit
    delayBetweenDownloads: 1500,    // 1.5 seconds
    exportMetadata: true,
});
```

### Available Options

- **`maxPages`**: Maximum number of pages to scrape (default: `Infinity`)
- **`delayBetweenDownloads`**: Milliseconds between PDF downloads (default: `1500`)
- **`exportMetadata`**: Export metadata to JSON/CSV (default: `true`)

##  Output Structure

After running the scraper, you'll find the following in the `downloads/` directory:

```
downloads/
├── 264-2012-OEFA_TFA.pdf
├── 019-2015-OEFA_TFA-SEPIM.pdf
├── 007-2016-OEFA_TFA-SEPIM.pdf
├── documents_metadata.json       # All document metadata in JSON
├── documents_metadata.csv         # All document metadata in CSV
└── failed_downloads.json          # Failed downloads with error details
```

### Metadata Files

**documents_metadata.json**:
```json
[
  {
    "index": 1,
    "expediente": "891-08-PAI",
    "administrado": "Corporación Pesquera Inca S.A.C.",
    "unidadFiscalizable": "Planta de Harina de Pescado Coishco",
    "sector": "PESQUERIA",
    "resolucion": "264-2012-OEFA/TFA",
    "uuid": "153a6d2a-cbed-40ef-b8ef-cd2272b19867",
    "downloadButtonId": "listarDetalleInfraccionRAAForm:dt:0:j_idt63"
  }
]
```

**failed_downloads.json**:
```json
{
  "totalFailed": 2,
  "timestamp": "2026-01-15T14:30:00.000Z",
  "failures": [
    {
      "document": { /* document info */ },
      "error": "429_TOO_MANY_REQUESTS",
      "attempts": 5,
      "timestamp": "2026-01-15T14:30:00.000Z"
    }
  ]
}
```

##  Configuration

### Retry Settings

Modify the retry behavior in the `OEFAScraper` class:

```typescript
private maxRetries: number = 5;        // Maximum retry attempts
private baseBackoffMs: number = 1000;  // Base backoff time (1 second)
```

**Exponential Backoff Formula**: `backoffTime = 2^attempt * baseBackoffMs`

- Attempt 1: 2s
- Attempt 2: 4s
- Attempt 3: 8s
- Attempt 4: 16s
- Attempt 5: 32s

### Download Delays

```typescript
await scraper.downloadAll({
    delayBetweenDownloads: 2000  // 2 seconds between downloads
});
```

##  Error Handling

### 429 Too Many Requests

The scraper automatically handles rate limiting:

1. Detects 429 HTTP status codes
2. Implements exponential backoff retry strategy
3. Retries up to 5 times with increasing delays
4. Logs failed downloads after max retries

### Failed Downloads

All failed downloads are:
- Logged to console with error details
- Saved to `failed_downloads.json`
- Tracked in execution statistics

### Retry Failed Downloads

To retry failed downloads, use the `failed_downloads.json` file:

```typescript
const failedData = JSON.parse(fs.readFileSync('downloads/failed_downloads.json', 'utf-8'));
const failedDocs = failedData.failures.map(f => f.document);

for (const doc of failedDocs) {
    await scraper.downloadPDFWithRetry(doc);
}
```

##  Execution Summary

After completion, the scraper displays a comprehensive summary:

```
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
 EXECUTION SUMMARY
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Total documents found:    50
 Successful downloads:   47
 Failed downloads:       3
 Skipped downloads:      0
  Total duration:         125.34s
 Success rate:          94.0%
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
```

##  Testing

Test with a small subset first:

```typescript
// Limit to first page only
await scraper.downloadAll({ maxPages: 1 });

// Limit to first 3 pages
await scraper.downloadAll({ maxPages: 3 });
```

##  Code Structure

```
src/
└── scraper.ts          # Main scraper implementation
    ├── OEFAScraper     # Main scraper class
    ├── DocumentInfo    # Document metadata interface
    ├── FailedDownload  # Failed download tracking interface
    └── ScraperStats    # Statistics interface
```
