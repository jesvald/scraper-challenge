import axios, { AxiosInstance } from 'axios';
import * as cheerio from 'cheerio';
import * as fs from 'fs';
import * as path from 'path';

interface ScraperConfig {
    baseUrl: string;
    downloadDir: string;
}

interface DocumentInfo {
    index: number;
    expediente: string;
    administrado: string;
    unidadFiscalizable: string;
    sector: string;
    resolucion: string;
    uuid: string;
    downloadButtonId: string;
}

interface FailedDownload {
    document: DocumentInfo;
    error: string;
    attempts: number;
    timestamp: string;
}

interface ScraperStats {
    totalDocuments: number;
    successfulDownloads: number;
    failedDownloads: number;
    skippedDownloads: number;
    startTime: Date;
    endTime?: Date;
}

class OEFAScraper {
    private axiosInstance: AxiosInstance;
    private config: ScraperConfig;
    private viewState: string = '';
    private sessionCookie: string = '';
    private failedDownloads: FailedDownload[] = [];
    private stats: ScraperStats = {
        totalDocuments: 0,
        successfulDownloads: 0,
        failedDownloads: 0,
        skippedDownloads: 0,
        startTime: new Date(),
    };
    private maxRetries: number = 5;
    private baseBackoffMs: number = 1000;
    private currentPageIndex: number = 0;  // Tracks dt_first parameter (0, 10, 20, ...)
    private rowsPerPage: number = 10;       // Number of rows per page

    constructor(config: ScraperConfig) {
        this.config = config;
        this.axiosInstance = axios.create({
            baseURL: config.baseUrl,
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
                'Accept-Language': 'es-ES,es;q=0.9,en;q=0.8',
                'Accept-Encoding': 'gzip, deflate, br',
                'Connection': 'keep-alive',
            },
            maxRedirects: 5,
            validateStatus: () => true,
        });

        if (!fs.existsSync(config.downloadDir)) {
            fs.mkdirSync(config.downloadDir, { recursive: true });
        }
    }

    /**
     * Initialize session by loading the initial page
     */
    async initialize(): Promise<void> {
        console.log('Initializing session...');
        const response = await this.axiosInstance.get('/repdig/consulta/consultaTfa.xhtml');

        // Extract session cookie
        const cookies = response.headers['set-cookie'];
        if (cookies) {
            const jsessionid = cookies.find(c => c.includes('JSESSIONID'));
            if (jsessionid) {
                this.sessionCookie = jsessionid.split(';')[0];
                console.log('Session cookie obtained:', this.sessionCookie);
            }
        }

        // Extract ViewState
        const $ = cheerio.load(response.data);
        this.viewState = $('input[name="javax.faces.ViewState"]').val() as string || '';
        console.log('ViewState obtained (first 50 chars):', this.viewState.substring(0, 50) + '...');
    }

    /**
     * Submit the search form to get all documents (no filtering)
     */
    async searchDocuments(): Promise<DocumentInfo[]> {
        console.log('Searching for all documents...');

        const formData: Record<string, string> = {
            'listarDetalleInfraccionRAAForm': 'listarDetalleInfraccionRAAForm',
            'listarDetalleInfraccionRAAForm:txtNroexp': '',
            'listarDetalleInfraccionRAAForm:j_idt21': '',
            'listarDetalleInfraccionRAAForm:j_idt25': '',
            'listarDetalleInfraccionRAAForm:idsector': '',
            'listarDetalleInfraccionRAAForm:j_idt34': '',
            'javax.faces.ViewState': this.viewState,
            'listarDetalleInfraccionRAAForm:btnBuscar': 'listarDetalleInfraccionRAAForm:btnBuscar',
        };

        // Make a regular POST request (not AJAX) to get full HTML response
        const response = await this.axiosInstance.post(
            '/repdig/consulta/consultaTfa.xhtml',
            new URLSearchParams(formData).toString(),
            {
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded',
                    'Cookie': this.sessionCookie,
                    'Referer': `${this.config.baseUrl}/repdig/consulta/consultaTfa.xhtml`,
                },
            }
        );

        const $ = cheerio.load(response.data);

        // Update ViewState
        const newViewState = $('input[name="javax.faces.ViewState"]').val() as string;
        if (newViewState) {
            this.viewState = newViewState;
            console.log('ViewState updated');
        }

        // Extract document information
        const documents = this.extractDocuments($);
        console.log(`Found ${documents.length} documents`);

        return documents;
    }

    /**
     * Extract document information from the page
     * Handles both full page HTML and AJAX fragment responses
     */
    private extractDocuments($: cheerio.CheerioAPI): DocumentInfo[] {
        const documents: DocumentInfo[] = [];

        // Try to find rows in the full table structure first (initial page load)
        let rows = $('#listarDetalleInfraccionRAAForm\\:dt_data tr[data-ri]');

        // If not found, we might be dealing with an AJAX response that only contains <tr> elements
        if (rows.length === 0) {
            rows = $('tr[data-ri]');
        }

        // Debug: Check what cheerio is seeing
        const allTr = $('tr');
        const allWithDataRi = $('[data-ri]');
        console.log(`   [extractDocuments] Total <tr> elements: ${allTr.length}`);
        console.log(`   [extractDocuments] Elements with data-ri: ${allWithDataRi.length}`);
        console.log(`   [extractDocuments] Found ${rows.length} rows with data-ri attribute`);

        if (rows.length === 0 && allTr.length > 0) {
            console.log(`   [extractDocuments] First <tr> HTML: ${allTr.first().toString().substring(0, 200)}`);
        }

        rows.each((i, row) => {
            const $row = $(row);
            const cells = $row.find('td');

            if (cells.length >= 7) {
                const expediente = $(cells[1]).text().trim();
                const administrado = $(cells[2]).text().trim();
                const unidadFiscalizable = $(cells[3]).text().trim();
                const sector = $(cells[4]).text().trim();
                const resolucion = $(cells[5]).text().trim();

                // Extract the PDF download link
                const $link = $(cells[6]).find('a');
                const onclick = $link.attr('onclick') || '';

                // Parse the onclick to extract UUID and button ID
                // onclick format: mojarra.jsfcljs(document.getElementById('listarDetalleInfraccionRAAForm'),{'listarDetalleInfraccionRAAForm:dt:0:j_idt63':'listarDetalleInfraccionRAAForm:dt:0:j_idt63','param_uuid':'153a6d2a-cbed-40ef-b8ef-cd2272b19867'},'');return false
                const uuidMatch = onclick.match(/param_uuid['"]\s*:\s*['"]([^'"]+)['"]/);
                const buttonIdMatch = onclick.match(/listarDetalleInfraccionRAAForm:dt:\d+:j_idt\d+/);

                if (uuidMatch && buttonIdMatch) {
                    documents.push({
                        index: i + 1,
                        expediente,
                        administrado,
                        unidadFiscalizable,
                        sector,
                        resolucion,
                        uuid: uuidMatch[1],
                        downloadButtonId: buttonIdMatch[0],
                    });
                }
            }
        });

        return documents;
    }

    /**
     * Download a specific PDF document with retry logic
     */
    async downloadPDF(doc: DocumentInfo): Promise<void> {
        console.log(`[${doc.index}] Downloading: ${doc.resolucion} - ${doc.administrado}`);

        // Use a generic button ID - the UUID is what actually identifies the document
        // The row index in the button ID doesn't matter as long as the UUID is correct
        const genericButtonId = 'listarDetalleInfraccionRAAForm:dt:0:j_idt63';

        const formData: Record<string, string> = {
            'listarDetalleInfraccionRAAForm': 'listarDetalleInfraccionRAAForm',
            'javax.faces.ViewState': this.viewState,
            [genericButtonId]: genericButtonId,
            'param_uuid': doc.uuid,
        };

        const response = await this.axiosInstance.post(
            '/repdig/consulta/consultaTfa.xhtml',
            new URLSearchParams(formData).toString(),
            {
                headers: {
                    'Content-Type': 'application/x-www-form-urlencoded',
                    'Cookie': this.sessionCookie,
                    'Referer': `${this.config.baseUrl}/repdig/consulta/consultaTfa.xhtml`,
                },
                responseType: 'arraybuffer',
            }
        );

        // Check for 429 error
        if (response.status === 429) {
            throw new Error('429_TOO_MANY_REQUESTS');
        }

        // Check if response is actually a PDF
        const contentType = response.headers['content-type'] || '';
        const contentDisposition = response.headers['content-disposition'] || '';

        // Check if it's a PDF by content-type, file signature, or content-disposition
        const isPDF = contentType.includes('pdf') ||
            contentType.includes('octet-stream') ||
            contentDisposition.includes('.pdf');

        // Also check PDF magic bytes (%PDF)
        const buffer = Buffer.from(response.data);
        const hasPDFSignature = buffer.length > 4 &&
            buffer[0] === 0x25 && // %
            buffer[1] === 0x50 && // P
            buffer[2] === 0x44 && // D
            buffer[3] === 0x46;   // F

        if (isPDF && hasPDFSignature) {
            const filename = this.sanitizeFilename(doc.resolucion, doc.expediente);
            const filepath = path.join(this.config.downloadDir, filename);

            fs.writeFileSync(filepath, buffer);
            console.log(`[${doc.index}]  Saved: ${filename} (${(buffer.length / 1024).toFixed(2)} KB)`);
            this.stats.successfulDownloads++;
        } else {
            console.log(`[${doc.index}] ERROR: Not a valid PDF (Content-Type: ${contentType}, Has PDF signature: ${hasPDFSignature})`);

            // Save first 200 bytes for debugging
            const preview = buffer.slice(0, 200).toString('utf-8', 0, Math.min(200, buffer.length));
            console.log(`[${doc.index}] Preview: ${preview.substring(0, 100)}...`);

            // Update ViewState if it's an HTML response
            if (contentType.includes('html') || contentType.includes('xml')) {
                try {
                    const $ = cheerio.load(buffer.toString());
                    const newViewState = $('input[name="javax.faces.ViewState"]').val() as string;
                    if (newViewState) {
                        this.viewState = newViewState;
                    }
                } catch (e) {
                    // Ignore parse errors
                }
            }

            throw new Error('Invalid PDF response');
        }
    }

    /**
     * Download PDF with exponential backoff retry logic for 429 errors
     */
    async downloadPDFWithRetry(doc: DocumentInfo): Promise<boolean> {
        for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
            try {
                await this.downloadPDF(doc);
                return true;
            } catch (error) {
                const errorMessage = error instanceof Error ? error.message : String(error);

                if (errorMessage === '429_TOO_MANY_REQUESTS') {
                    const backoffTime = Math.pow(2, attempt) * this.baseBackoffMs;
                    console.log(`[${doc.index}] WARNING:  429 Error - Retry ${attempt}/${this.maxRetries} in ${backoffTime}ms...`);

                    if (attempt < this.maxRetries) {
                        await this.delay(backoffTime);
                        continue;
                    }
                }

                // Log failed download
                console.error(`[${doc.index}] ERROR: Failed after ${attempt} attempts: ${errorMessage}`);
                this.failedDownloads.push({
                    document: doc,
                    error: errorMessage,
                    attempts: attempt,
                    timestamp: new Date().toISOString(),
                });
                this.stats.failedDownloads++;
                return false;
            }
        }
        return false;
    }

    /**
     * Download all documents with pagination support
     */
    async downloadAll(options?: {
        maxPages?: number;
        delayBetweenDownloads?: number;
        exportMetadata?: boolean;
    }): Promise<void> {
        const maxPages = options?.maxPages || Infinity;
        const delayMs = options?.delayBetweenDownloads || 1500;
        const exportMetadata = options?.exportMetadata ?? true;

        this.stats.startTime = new Date();
        this.currentPageIndex = 0; // Reset pagination
        let allDocuments: DocumentInfo[] = [];
        let currentPage = 1;

        console.log('Starting scraper...');
        console.log('='.repeat(60));

        // Fetch first page
        console.log(`\n Fetching page ${currentPage}...`);
        const firstPageDocs = await this.searchDocuments();

        if (firstPageDocs.length === 0) {
            console.log('WARNING:  No documents found.');
            return;
        }

        allDocuments = allDocuments.concat(firstPageDocs);
        console.log(` Found ${firstPageDocs.length} documents on page ${currentPage}`);

        // Fetch remaining pages
        while (currentPage < maxPages) {
            const pageDocs = await this.navigateToNextPage();
            if (!pageDocs) {
                console.log(' Reached last page.');
                break;
            }

            currentPage++;
            allDocuments = allDocuments.concat(pageDocs);
            console.log(` Found ${pageDocs.length} documents on page ${currentPage}`);

            await this.delay(1000); // Delay between page requests
        }

        this.stats.totalDocuments = allDocuments.length;

        if (allDocuments.length === 0) {
            console.log('\nWARNING:  No documents found.');
            return;
        }

        console.log('\n='.repeat(60));
        console.log(` Starting download of ${allDocuments.length} documents...`);
        console.log('='.repeat(60));

        // Download all documents
        for (let i = 0; i < allDocuments.length; i++) {
            const doc = allDocuments[i];
            const progress = `[${i + 1}/${allDocuments.length}]`;

            console.log(`\n${progress} Processing: ${doc.resolucion}`);

            const success = await this.downloadPDFWithRetry(doc);

            if (!success) {
                this.stats.skippedDownloads++;
            }

            // Progress update
            const successRate = ((this.stats.successfulDownloads / (i + 1)) * 100).toFixed(1);
            console.log(`   Progress: ${successRate}% success rate`);

            // Add delay between downloads to avoid rate limiting
            if (i < allDocuments.length - 1) {
                await this.delay(delayMs);
            }
        }

        this.stats.endTime = new Date();

        // Export metadata and failed downloads
        if (exportMetadata) {
            this.exportMetadata(allDocuments);
        }

        this.saveFailedDownloads();
        this.printSummary();
    }

    /**
     * Navigate to the next page of results using PrimeFaces AJAX pagination
     * Returns the documents from the next page, or null if there are no more pages
     */
    private async navigateToNextPage(): Promise<DocumentInfo[] | null> {
        // Increment the page index (0 -> 10 -> 20 -> 30, etc.)
        this.currentPageIndex += this.rowsPerPage;

        console.log(`   Navigating to next page (dt_first: ${this.currentPageIndex})...`);

        // Build the AJAX pagination request (PrimeFaces format)
        const formData: Record<string, string> = {
            'javax.faces.partial.ajax': 'true',
            'javax.faces.source': 'listarDetalleInfraccionRAAForm:dt',
            'javax.faces.partial.execute': 'listarDetalleInfraccionRAAForm:dt',
            'javax.faces.partial.render': 'listarDetalleInfraccionRAAForm:dt',
            'listarDetalleInfraccionRAAForm:dt_pagination': 'true',
            'listarDetalleInfraccionRAAForm:dt_first': this.currentPageIndex.toString(),
            'listarDetalleInfraccionRAAForm:dt_rows': this.rowsPerPage.toString(),
            'listarDetalleInfraccionRAAForm:dt_skipChildren': 'true',
            'listarDetalleInfraccionRAAForm:dt_encodeFeature': 'true',
            'javax.faces.ViewState': this.viewState,
            'listarDetalleInfraccionRAAForm': 'listarDetalleInfraccionRAAForm',
        };

        try {
            const response = await this.axiosInstance.post(
                '/repdig/consulta/consultaTfa.xhtml',
                new URLSearchParams(formData).toString(),
                {
                    headers: {
                        'Content-Type': 'application/x-www-form-urlencoded',
                        'Cookie': this.sessionCookie,
                        'Referer': `${this.config.baseUrl}/repdig/consulta/consultaTfa.xhtml`,
                        'Faces-Request': 'partial/ajax',
                        'X-Requested-With': 'XMLHttpRequest',
                    },
                }
            );

            // Parse the AJAX response (PrimeFaces returns XML with CDATA sections)
            const responseText = typeof response.data === 'string' ? response.data : String(response.data);

            // Debug: Log response details
            console.log(`   Response status: ${response.status}`);
            console.log(`   Response type: ${typeof response.data}`);
            console.log(`   Response length: ${responseText.length} chars`);
            console.log(`   Response preview: ${responseText.substring(0, 200)}...`);

            // Extract the updated HTML from CDATA section
            const cdataMatch = responseText.match(/<!\[CDATA\[([\s\S]*?)\]\]>/);
            if (!cdataMatch) {
                console.log('   WARNING:  No CDATA found in response');
                console.log(`   Full response: ${responseText.substring(0, 500)}`);
                return null;
            }

            console.log(`    CDATA found, length: ${cdataMatch[1].length} chars`);
            let htmlContent = cdataMatch[1];

            // Debug: Save HTML content to file for inspection
            if (this.currentPageIndex === 10) {  // Only save first pagination request
                const debugPath = path.join(this.config.downloadDir, 'debug_ajax_response.html');
                fs.writeFileSync(debugPath, htmlContent);
                console.log(`    Debug: Saved AJAX HTML to ${debugPath}`);
            }

            // IMPORTANT: The AJAX response contains raw <tr> elements without a table wrapper
            // Cheerio needs proper HTML structure to parse correctly
            // Wrap the content in table tags if it starts with <tr>
            if (htmlContent.trim().startsWith('<tr')) {
                htmlContent = `<table><tbody>${htmlContent}</tbody></table>`;
                console.log(`    Wrapped <tr> elements in table structure`);
            }

            const $ = cheerio.load(htmlContent);

            // Update ViewState from the response
            const viewStateMatch = responseText.match(/<update id="javax\.faces\.ViewState"><!\[CDATA\[(.*?)\]\]><\/update>/);
            if (viewStateMatch) {
                this.viewState = viewStateMatch[1];
                console.log(`    ViewState updated (${this.viewState.substring(0, 50)}...)`);
            } else {
                console.log(`   WARNING:  ViewState not found in response`);
            }

            // Check if the "next page" button is disabled (indicates last page)
            const nextButton = $('.ui-paginator-next');
            const isDisabled = nextButton.hasClass('ui-state-disabled') ||
                nextButton.attr('aria-disabled') === 'true';

            console.log(`   Next button disabled: ${isDisabled}`);
            console.log(`   Next button classes: ${nextButton.attr('class')}`);
            console.log(`   Next button HTML: ${nextButton.length > 0 ? nextButton.toString().substring(0, 200) : 'NOT FOUND'}`);

            // Extract documents from the AJAX response
            const documents = this.extractDocuments($);
            console.log(`   Extracted ${documents.length} documents`);

            if (documents.length === 0 || isDisabled) {
                return null;
            }

            return documents;

        } catch (error) {
            console.error('   ERROR: Error navigating to next page:', error instanceof Error ? error.message : error);
            return null;
        }
    }

    private sanitizeFilename(resolucion: string, expediente: string): string {
        const base = resolucion || expediente || 'document';
        return base
            .replace(/[^a-z0-9\-]/gi, '_')
            .replace(/_+/g, '_')
            .replace(/^_|_$/g, '')
            .substring(0, 200) + '.pdf';
    }

    private delay(ms: number): Promise<void> {
        return new Promise(resolve => setTimeout(resolve, ms));
    }

    /**
     * Save failed downloads to a JSON file
     */
    private saveFailedDownloads(): void {
        if (this.failedDownloads.length === 0) {
            return;
        }

        const filepath = path.join(this.config.downloadDir, 'failed_downloads.json');
        const data = {
            totalFailed: this.failedDownloads.length,
            timestamp: new Date().toISOString(),
            failures: this.failedDownloads,
        };

        fs.writeFileSync(filepath, JSON.stringify(data, null, 2));
        console.log(`\n Failed downloads saved to: ${filepath}`);
    }

    /**
     * Export document metadata to JSON and CSV
     */
    private exportMetadata(documents: DocumentInfo[]): void {
        // Export to JSON
        const jsonPath = path.join(this.config.downloadDir, 'documents_metadata.json');
        fs.writeFileSync(jsonPath, JSON.stringify(documents, null, 2));
        console.log(`\n Metadata exported to JSON: ${jsonPath}`);

        // Export to CSV
        const csvPath = path.join(this.config.downloadDir, 'documents_metadata.csv');
        const csvHeader = 'Index,Expediente,Administrado,Unidad Fiscalizable,Sector,Resolución,UUID\n';
        const csvRows = documents.map(doc =>
            `${doc.index},"${doc.expediente}","${doc.administrado}","${doc.unidadFiscalizable}","${doc.sector}","${doc.resolucion}",${doc.uuid}`
        ).join('\n');

        fs.writeFileSync(csvPath, csvHeader + csvRows);
        console.log(` Metadata exported to CSV: ${csvPath}`);
    }

    /**
     * Print execution summary
     */
    private printSummary(): void {
        const duration = this.stats.endTime
            ? (this.stats.endTime.getTime() - this.stats.startTime.getTime()) / 1000
            : 0;

        console.log('\n='.repeat(60));
        console.log(' EXECUTION SUMMARY');
        console.log('='.repeat(60));
        console.log(`Total documents found:    ${this.stats.totalDocuments}`);
        console.log(` Successful downloads:   ${this.stats.successfulDownloads}`);
        console.log(`ERROR: Failed downloads:       ${this.stats.failedDownloads}`);
        console.log(` Skipped downloads:      ${this.stats.skippedDownloads}`);
        console.log(`  Total duration:         ${duration.toFixed(2)}s`);

        if (this.stats.totalDocuments > 0) {
            const successRate = (this.stats.successfulDownloads / this.stats.totalDocuments * 100).toFixed(1);
            console.log(` Success rate:          ${successRate}%`);
        }

        console.log('='.repeat(60));
    }

    /**
     * Get scraper statistics
     */
    getStats(): ScraperStats {
        return { ...this.stats };
    }

    /**
     * Get failed downloads
     */
    getFailedDownloads(): FailedDownload[] {
        return [...this.failedDownloads];
    }


}

// Usage example
async function main() {
    const scraper = new OEFAScraper({
        baseUrl: 'https://publico.oefa.gob.pe',
        downloadDir: './downloads',
    });

    try {
        // Initialize session
        console.log(' Initializing OEFA Scraper...\n');
        await scraper.initialize();

        // Download all documents with custom options
        await scraper.downloadAll({
            maxPages: 3,                    // Limit to 3 pages for testing
            delayBetweenDownloads: 1500,    // 1.5 seconds between downloads
            exportMetadata: true,            // Export JSON and CSV
        });

        console.log('\n Scraper execution completed!');

        // Access statistics
        const stats = scraper.getStats();
        const failedDownloads = scraper.getFailedDownloads();

        if (failedDownloads.length > 0) {
            console.log(`\nWARNING:  ${failedDownloads.length} downloads failed. Check downloads/failed_downloads.json for details.`);
        }

    } catch (error) {
        console.error('\nERROR: Fatal Error:', error instanceof Error ? error.message : error);
        process.exit(1);
    }
}

if (require.main === module) {
    main();
}

export { OEFAScraper, DocumentInfo, ScraperConfig, FailedDownload, ScraperStats };