function createWorkerFromFunction(fn) {
    const body = fn.toString();
    const source = body.slice(body.indexOf('{') + 1, body.lastIndexOf('}'));
    const blob = new Blob([source], { type: 'application/javascript' });
    return new Worker(URL.createObjectURL(blob));
}

function babylonWorkerThread() {
    const ALPHABET_EN = 'abcdefghijklmnopqrstuvwxyz ,.\n';
    const ALPHABET_UK = 'абвгґджеєжзиійклмнопрстуфхцчшщьюя ,.\n';
    const PAGE_LENGTH = 2560;
    const HEADER_LENGTH = 10;
    const MAX_PAGE_NUMBER = 999999;

    function getAlphabet(language) {
        return language === 'uk' ? ALPHABET_UK : ALPHABET_EN;
    }

    function formatAddress(pageNumber) {
        const hexagon = Math.floor(pageNumber / 1000000) + 1;
        const wall = Math.floor((pageNumber % 1000000) / 100000) + 1;
        const shelf = Math.floor((pageNumber % 100000) / 10000) + 1;
        const volume = Math.floor((pageNumber % 10000) / 100) + 1;
        const page = (pageNumber % 100) + 1;

        return `${hexagon}-${wall}-${shelf}-${volume}-${page}`;
    }

    function lcgNext(seed) {
        const A = 6364136223846793005n;
        const C = 1442695040888963407n;
        const MASK = (1n << 128n) - 1n;
        return (seed * A + C) & MASK;
    }

    function mixSeed(seed) {
        const MIX = 0x5851f42d4c957f2dn;
        const XOR = 0x9e3779b97f4a7c15n;
        const MASK = (1n << 128n) - 1n;
        return ((BigInt(seed) ^ XOR) * MIX) & MASK;
    }

    function unbiasedIndex(seed, alphabetSize) {
        const range = BigInt(alphabetSize);
        const mask = (1n << 128n) - 1n;
        const limit = mask - (mask % range);
        let value = seed;

        while (value >= limit) {
            value = lcgNext(value);
        }

        return {
            index: Number(value % range),
            nextSeed: lcgNext(value)
        };
    }

    function encodePagePrefix(pageNumber, alphabetSize) {
        const base = BigInt(alphabetSize);
        const digits = Array(HEADER_LENGTH).fill(0);
        let value = BigInt(pageNumber);

        for (let i = HEADER_LENGTH - 1; i >= 0; i -= 1) {
            digits[i] = Number(value % base);
            value /= base;
        }

        return digits.map((digit, index) => Number((BigInt(digit) + BigInt(index) * 11n + 7n) % base));
    }

    function decodePagePrefix(text, alphabet) {
        const base = BigInt(alphabet.length);

        if (text.length < HEADER_LENGTH) {
            return null;
        }

        let value = 0n;
        for (let index = 0; index < HEADER_LENGTH; index += 1) {
            const symbol = text[index];
            const symbolIndex = alphabet.indexOf(symbol);

            if (symbolIndex === -1) {
                return null;
            }

            const digit = Number((BigInt(symbolIndex) - BigInt(index) * 11n - 7n + base * 100n) % base);
            value = value * base + BigInt(digit);
        }

        if (value > BigInt(MAX_PAGE_NUMBER)) {
            return null;
        }

        return Number(value);
    }

    function escapeHtml(text) {
        return String(text)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    function escapeRegExp(text) {
        return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    function highlightContent(content, query) {
        const escaped = escapeHtml(content);
        const regexp = new RegExp(escapeRegExp(query), 'gi');
        return escaped.replace(regexp, (match) => `<span class="highlight">${match}</span>`);
    }

    function generatePageContent(pageNumber, language) {
        const alphabet = getAlphabet(language);
        const alphabetSize = alphabet.length;
        const headerIndices = encodePagePrefix(pageNumber, alphabetSize);

        let content = headerIndices.map((index) => alphabet[index]).join('');
        let seed = mixSeed(pageNumber);

        while (content.length < PAGE_LENGTH) {
            const next = unbiasedIndex(seed, alphabetSize);
            content += alphabet[next.index];
            seed = next.nextSeed;
        }

        return content;
    }

    function decodeText(text, language) {
        const alphabet = getAlphabet(language);
        const pageNumber = decodePagePrefix(text, alphabet);

        if (pageNumber === null) {
            return { error: 'Не вдалося знайти адресу.' };
        }

        if (text.length !== PAGE_LENGTH) {
            return { error: 'Потрібен повний текст сторінки для пошуку.' };
        }

        const expected = generatePageContent(pageNumber, language);
        if (expected !== text) {
            return { error: 'Текст не відповідає жодній згенерованій сторінці.' };
        }

        return {
            pageNumber,
            address: formatAddress(pageNumber)
        };
    }

    self.addEventListener('message', (event) => {
        const { id, type, payload } = event.data;
        const response = { id, success: false, payload: null, error: null };

        try {
            if (type === 'generate') {
                const pages = payload.pages.map((pageNumber) => ({
                    pageNumber,
                    address: formatAddress(pageNumber),
                    content: generatePageContent(pageNumber, payload.language)
                }));
                response.success = true;
                response.payload = { pages };
            } else if (type === 'decode') {
                const result = decodeText(payload.text, payload.language);
                if (result.error) {
                    response.success = false;
                    response.error = result.error;
                } else {
                    response.success = true;
                    response.payload = result;
                }
            } else if (type === 'search') {
                const query = String(payload.query || '').trim();
                const normalizedQuery = query.toLowerCase();
                const hits = [];

                if (normalizedQuery.length === 0) {
                    response.success = false;
                    response.error = 'Пошуковий запит не може бути порожнім.';
                } else {
                    payload.pages.forEach((pageNumber) => {
                        const content = generatePageContent(pageNumber, payload.language);
                        if (content.toLowerCase().includes(normalizedQuery)) {
                            hits.push({
                                pageNumber,
                                address: formatAddress(pageNumber),
                                content: highlightContent(content, query)
                            });
                        }
                    });

                    response.success = true;
                    response.payload = { hits };
                }
            } else {
                response.success = false;
                response.error = `Unknown worker message type: ${type}`;
            }
        } catch (error) {
            response.success = false;
            response.error = error?.message || 'Worker error';
        }

        self.postMessage(response);
    });
}

class BabylonLibrary {
    constructor() {
        this.currentLanguage = 'uk';
        this.currentMode = 'single';

        this.PAGE_LENGTH = 2560;
        this.HEADER_LENGTH = 10;
        this.MAX_PAGE_NUMBER = 999999;

        this.translations = {
            uk: {
                stats: 'Адреса: {{address}}, Символів: {{chars}}',
                startAfterEnd: 'Початкова сторінка не може бути більшою за кінцеву!',
                maxPages: 'Максимум 100 сторінок за раз!',
                invalidSearch: 'Вставте слово, фразу або текст для пошуку.',
                notFound: 'Нічого не знайдено.',
                foundPages: 'Знайдено на сторінках: {{pages}}',
                foundOnePage: 'Знайдено на сторінці: {{pages}}'
            },
            en: {
                stats: 'Address: {{address}}, Characters: {{chars}}',
                startAfterEnd: 'Start page cannot be greater than end page!',
                maxPages: 'Maximum 100 pages at once!',
                invalidSearch: 'Paste a word, phrase or page text to search.',
                notFound: 'No results found.',
                foundPages: 'Found on pages: {{pages}}',
                foundOnePage: 'Found on page: {{pages}}'
            }
        };

        this.worker = null;
        this.requestId = 1;
        this.pendingRequests = new Map();

        this.init();
    }

    init() {
        this.setupWorker();
        this.setupEventListeners();
        this.toggleModeUI();
    }

    setupWorker() {
        if (!window.Worker) return;

        try {
            this.worker = createWorkerFromFunction(babylonWorkerThread);
            this.worker.addEventListener('message', (event) => {
                const { id, success, payload, error } = event.data;
                const resolver = this.pendingRequests.get(id);
                if (!resolver) return;
                this.pendingRequests.delete(id);
                resolver(success ? payload : { error: error || 'Worker error' });
            });
        } catch (error) {
            console.warn('Неможливо ініціалізувати Web Worker:', error);
            this.worker = null;
        }
    }

    postWorkerMessage(type, payload) {
        if (!this.worker) {
            if (type === 'generate') {
                return Promise.resolve(this.generatePagesSync(payload.pages, payload.language));
            }
            if (type === 'decode') {
                return Promise.resolve(this.decodeTextSync(payload.text, payload.language));
            }
            if (type === 'search') {
                return Promise.resolve(this.searchTextSync(payload.query, payload.pages, payload.language));
            }
            return Promise.resolve({ error: 'Worker unavailable' });
        }

        return new Promise((resolve) => {
            const id = this.requestId++;
            this.pendingRequests.set(id, resolve);
            this.worker.postMessage({ id, type, payload });
        });
    }

    setupEventListeners() {
        document.querySelectorAll('input[name="mode"]').forEach((radio) => {
            radio.addEventListener('change', (e) => {
                this.currentMode = e.target.value;
                this.toggleModeUI();
            });
        });

        document.getElementById('language').addEventListener('change', (e) => {
            this.currentLanguage = e.target.value;
        });

        document.getElementById('generate-btn').addEventListener('click', () => this.generate());
        document.getElementById('search-btn').addEventListener('click', () => this.searchText());

        ['page-number', 'start-page', 'end-page'].forEach((id) => {
            document.getElementById(id).addEventListener('keypress', (e) => {
                if (e.key === 'Enter') this.generate();
            });
        });

        document.getElementById('search-text').addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                this.searchText();
            }
        });
    }

    toggleModeUI() {
        const singleGroup = document.getElementById('single-page-group');
        const rangeGroup = document.getElementById('range-group');

        if (this.currentMode === 'single') {
            singleGroup.classList.remove('hidden');
            rangeGroup.classList.add('hidden');
        } else {
            singleGroup.classList.add('hidden');
            rangeGroup.classList.remove('hidden');
        }
    }

    setBusy(isBusy) {
        document.getElementById('generate-btn').disabled = isBusy;
        document.getElementById('search-btn').disabled = isBusy;
    }

    generate() {
        const contentDiv = document.getElementById('book-content');
        const infoStats = document.getElementById('info-stats');
        const pages = [];

        if (this.currentMode === 'single') {
            const pageNum = Math.max(1, parseInt(document.getElementById('page-number').value, 10) || 1);
            pages.push(pageNum);
        } else {
            const start = Math.max(1, parseInt(document.getElementById('start-page').value, 10) || 1);
            const end = Math.max(1, parseInt(document.getElementById('end-page').value, 10) || 1);

            if (start > end) {
                alert(this.translations[this.currentLanguage].startAfterEnd);
                return;
            }

            if (end - start > 99) {
                alert(this.translations[this.currentLanguage].maxPages);
                return;
            }

            for (let i = start; i <= end; i += 1) {
                pages.push(i);
            }
        }

        contentDiv.innerHTML = '';
        this.setBusy(true);

        this.postWorkerMessage('generate', { pages, language: this.currentLanguage })
            .then((result) => {
                this.setBusy(false);

                if (result.error) {
                    alert(result.error);
                    return;
                }

                this.renderPages(result.pages);

                const totalChars = result.pages.reduce((sum, page) => sum + page.content.length, 0);
                const firstAddress = result.pages.length > 0 ? result.pages[0].address : 'N/A';

                infoStats.textContent = this.translations[this.currentLanguage].stats
                    .replace('{{address}}', firstAddress)
                    .replace('{{chars}}', totalChars);
            })
            .catch((error) => {
                this.setBusy(false);
                console.error(error);
                alert('Помилка генерації сторінок');
            });
    }

    renderPages(pages, preserveHtml = false) {
        const contentDiv = document.getElementById('book-content');
        contentDiv.innerHTML = '';

        if (pages.length === 0) {
            contentDiv.innerHTML = '<p class="placeholder">Натисніть "Генерувати", щоб отримати контент</p>';
            return;
        }

        pages.forEach(({ address, content }) => {
            const pageElement = document.createElement('div');
            pageElement.className = 'page-item';

            const pageHeader = document.createElement('div');
            pageHeader.className = 'page-header';
            pageHeader.innerHTML = `<span class="page-number">🗂️ ${address}</span>`;

            const pageTextDiv = document.createElement('div');
            pageTextDiv.className = 'page-text';
            if (preserveHtml) {
                pageTextDiv.innerHTML = content;
            } else {
                pageTextDiv.textContent = content;
            }

            pageElement.appendChild(pageHeader);
            pageElement.appendChild(pageTextDiv);
            contentDiv.appendChild(pageElement);
        });
    }

    searchText() {
        const searchInput = document.getElementById('search-text');
        const searchResult = document.getElementById('search-result');
        const query = searchInput.value.trim();

        searchResult.textContent = '';

        if (!query) {
            searchResult.textContent = this.translations[this.currentLanguage].invalidSearch;
            return;
        }

        const range = this.getSearchPages();
        if (range.error) {
            searchResult.textContent = range.error;
            return;
        }

        if (!range.pages.length) {
            searchResult.textContent = this.translations[this.currentLanguage].notFound;
            return;
        }

        this.setBusy(true);

        this.postWorkerMessage('search', {
            query,
            pages: range.pages,
            language: this.currentLanguage
        })
            .then((result) => {
                this.setBusy(false);

                if (result.error) {
                    searchResult.textContent = result.error;
                    return;
                }

                if (!result.hits || !result.hits.length) {
                    searchResult.textContent = this.translations[this.currentLanguage].notFound;
                    return;
                }

                const pageLabels = result.hits.map((hit) => hit.address).join(', ');
                const template = result.hits.length === 1
                    ? this.translations[this.currentLanguage].foundOnePage
                    : this.translations[this.currentLanguage].foundPages;

                searchResult.innerHTML = `<strong>${template.replace('{{pages}}', pageLabels)}</strong>`;
                this.renderPages(result.hits, true);
            })
            .catch((error) => {
                this.setBusy(false);
                console.error(error);
                searchResult.textContent = this.translations[this.currentLanguage].notFound;
            });
    }

    getSearchPages() {
        if (this.currentMode === 'single') {
            const pageNum = Math.max(1, parseInt(document.getElementById('page-number').value, 10) || 1);
            return { pages: [pageNum] };
        }

        const start = Math.max(1, parseInt(document.getElementById('start-page').value, 10) || 1);
        const end = Math.max(1, parseInt(document.getElementById('end-page').value, 10) || 1);

        if (start > end) {
            return { pages: [], error: this.translations[this.currentLanguage].startAfterEnd };
        }

        if (end - start > 99) {
            return { pages: [], error: this.translations[this.currentLanguage].maxPages };
        }

        const pages = [];
        for (let i = start; i <= end; i += 1) {
            pages.push(i);
        }

        return { pages };
    }

    generatePagesSync(pages, language) {
        return {
            pages: pages.map((pageNumber) => ({
                pageNumber,
                address: this.formatAddress(pageNumber),
                content: this.generatePageContent(pageNumber, language)
            }))
        };
    }

    decodeTextSync(text, language) {
        const decoded = this.decodePageText(text, language);
        if (!decoded) {
            return { error: this.translations[this.currentLanguage].notFound };
        }
        return decoded;
    }

    searchTextSync(query, pages, language) {
        const normalizedQuery = query.toLowerCase();
        const hits = [];

        pages.forEach((pageNumber) => {
            const content = this.generatePageContent(pageNumber, language);
            if (content.toLowerCase().includes(normalizedQuery)) {
                hits.push({
                    pageNumber,
                    address: this.formatAddress(pageNumber),
                    content: this.highlightContent(content, query)
                });
            }
        });

        return { hits };
    }

    highlightContent(content, query) {
        const escaped = this.escapeHtml(content);
        const regexp = new RegExp(this.escapeRegExp(query), 'gi');
        return escaped.replace(regexp, (match) => `<span class="highlight">${match}</span>`);
    }

    escapeHtml(text) {
        return String(text)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    escapeRegExp(text) {
        return String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    getAlphabet(language) {
        return language === 'uk'
            ? 'абвгґджеєжзиійклмнопрстуфхцчшщьюя ,.\n'
            : 'abcdefghijklmnopqrstuvwxyz ,.\n';
    }

    formatAddress(pageNumber) {
        const hexagon = Math.floor(pageNumber / 1000000) + 1;
        const wall = Math.floor((pageNumber % 1000000) / 100000) + 1;
        const shelf = Math.floor((pageNumber % 100000) / 10000) + 1;
        const volume = Math.floor((pageNumber % 10000) / 100) + 1;
        const page = (pageNumber % 100) + 1;

        return `${hexagon}-${wall}-${shelf}-${volume}-${page}`;
    }

    lcgNext(seed) {
        const A = 6364136223846793005n;
        const C = 1442695040888963407n;
        const MASK = (1n << 128n) - 1n;
        return (seed * A + C) & MASK;
    }

    mixSeed(seed) {
        const MIX = 0x5851f42d4c957f2dn;
        const XOR = 0x9e3779b97f4a7c15n;
        const MASK = (1n << 128n) - 1n;
        return ((BigInt(seed) ^ XOR) * MIX) & MASK;
    }

    unbiasedIndex(seed, alphabetSize) {
        const range = BigInt(alphabetSize);
        const mask = (1n << 128n) - 1n;
        const limit = mask - (mask % range);
        let value = seed;

        while (value >= limit) {
            value = this.lcgNext(value);
        }

        return {
            index: Number(value % range),
            nextSeed: this.lcgNext(value)
        };
    }

    encodePagePrefix(pageNumber, alphabetSize) {
        const base = BigInt(alphabetSize);
        const digits = Array(this.HEADER_LENGTH).fill(0);
        let value = BigInt(pageNumber);

        for (let i = this.HEADER_LENGTH - 1; i >= 0; i -= 1) {
            digits[i] = Number(value % base);
            value /= base;
        }

        return digits.map((digit, index) => Number((BigInt(digit) + BigInt(index) * 11n + 7n) % base));
    }

    decodePagePrefix(text, alphabet) {
        const base = BigInt(alphabet.length);

        if (text.length < this.HEADER_LENGTH) {
            return null;
        }

        let value = 0n;
        for (let index = 0; index < this.HEADER_LENGTH; index += 1) {
            const symbol = text[index];
            const symbolIndex = alphabet.indexOf(symbol);

            if (symbolIndex === -1) {
                return null;
            }

            const digit = Number((BigInt(symbolIndex) - BigInt(index) * 11n - 7n + base * 100n) % base);
            value = value * base + BigInt(digit);
        }

        if (value > BigInt(this.MAX_PAGE_NUMBER)) {
            return null;
        }

        return Number(value);
    }

    generatePageContent(pageNumber, language) {
        const alphabet = this.getAlphabet(language);
        const alphabetSize = alphabet.length;
        const headerIndices = this.encodePagePrefix(pageNumber, alphabetSize);

        let content = headerIndices.map((index) => alphabet[index]).join('');
        let seed = this.mixSeed(pageNumber);

        while (content.length < this.PAGE_LENGTH) {
            const next = this.unbiasedIndex(seed, alphabetSize);
            content += alphabet[next.index];
            seed = next.nextSeed;
        }

        return content;
    }

    decodePageText(text, language) {
        const alphabet = this.getAlphabet(language);
        const pageNumber = this.decodePagePrefix(text, alphabet);

        if (pageNumber === null) {
            return null;
        }

        if (text.length !== this.PAGE_LENGTH) {
            return { error: this.translations[this.currentLanguage].invalidSearch };
        }

        const content = this.generatePageContent(pageNumber, language);
        if (content !== text) {
            return null;
        }

        return {
            pageNumber,
            address: this.formatAddress(pageNumber)
        };
    }
}

document.addEventListener('DOMContentLoaded', () => {
    window.babylon = new BabylonLibrary();
});
