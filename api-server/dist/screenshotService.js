"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.capturePageScreenshots = capturePageScreenshots;
const child_process_1 = require("child_process");
const fs = __importStar(require("fs"));
const http = __importStar(require("http"));
const os = __importStar(require("os"));
const path = __importStar(require("path"));
const util_1 = require("util");
const puppeteer_core_1 = __importDefault(require("puppeteer-core"));
const execAsync = (0, util_1.promisify)(child_process_1.exec);
const MIME_TYPES = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
};
function safeJoin(rootDir, relativePath) {
    const clean = relativePath.replace(/^\/+/, '').replace(/\\/g, '/');
    const parts = clean.split('/').filter((p) => p && p !== '.');
    if (parts.includes('..'))
        return null;
    const target = path.join(rootDir, ...parts);
    return target.startsWith(rootDir) ? target : null;
}
function startStaticServer(distDir) {
    const server = http.createServer((req, res) => {
        try {
            const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
            const filePath = safeJoin(distDir, urlPath === '/' ? 'index.html' : urlPath);
            if (filePath && fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
                const ext = path.extname(filePath).toLowerCase();
                res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
                fs.createReadStream(filePath).pipe(res);
                return;
            }
            // SPA fallback: unknown non-asset paths serve index.html
            if (!path.extname(urlPath)) {
                res.writeHead(200, { 'Content-Type': MIME_TYPES['.html'] });
                fs.createReadStream(path.join(distDir, 'index.html')).pipe(res);
                return;
            }
            res.writeHead(404, { 'Content-Type': 'text/plain' });
            res.end('Not Found');
        }
        catch {
            res.writeHead(500, { 'Content-Type': 'text/plain' });
            res.end('Internal Server Error');
        }
    });
    return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => resolve(server));
    });
}
async function launchBrowser() {
    const args = ['--no-sandbox', '--disable-gpu', '--hide-scrollbars'];
    const candidates = [
        process.env.PUPPETEER_EXECUTABLE_PATH,
        '/usr/bin/chromium-browser',
        '/usr/bin/chromium',
        '/usr/bin/google-chrome',
        '/usr/bin/google-chrome-stable',
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    ].filter((p) => Boolean(p));
    for (const executablePath of candidates) {
        if (fs.existsSync(executablePath)) {
            return puppeteer_core_1.default.launch({ executablePath, headless: true, args });
        }
    }
    for (const channel of ['chrome']) {
        try {
            return await puppeteer_core_1.default.launch({ channel, headless: true, args });
        }
        catch {
            // try next channel
        }
    }
    throw new Error('No Chrome/Chromium executable found for screenshots (set PUPPETEER_EXECUTABLE_PATH)');
}
async function screenshotPage(browser, url, width, height) {
    const page = await browser.newPage();
    try {
        await page.setViewport({ width, height });
        await page.goto(url, { waitUntil: 'networkidle2', timeout: 30000 });
        await new Promise((r) => setTimeout(r, 800));
        const shot = await page.screenshot({ type: 'jpeg', quality: 70 });
        return Buffer.from(shot).toString('base64');
    }
    finally {
        await page.close().catch(() => { });
    }
}
/**
 * Builds the generated project in a temp dir, serves dist/ locally and
 * captures headless-Chrome screenshots for visual QA. Throws on failure;
 * callers must degrade gracefully (see index.ts usage).
 */
async function capturePageScreenshots(files, activity) {
    const workDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'ai-visual-qa-'));
    let browser;
    let server;
    try {
        for (const file of files) {
            const target = safeJoin(workDir, file.path);
            if (!target)
                continue;
            await fs.promises.mkdir(path.dirname(target), { recursive: true });
            await fs.promises.writeFile(target, file.content, 'utf8');
        }
        activity?.emit({
            stage: 'visual_qa',
            type: 'command_started',
            status: 'running',
            title: 'Building preview for visual QA',
            command: 'npm install --no-audit --no-fund && npm run build',
        });
        const buildStartedAt = Date.now();
        await execAsync('npm install --no-audit --no-fund && npm run build', {
            cwd: workDir,
            timeout: 300000,
            maxBuffer: 10 * 1024 * 1024,
        });
        activity?.emit({
            stage: 'visual_qa',
            type: 'command_finished',
            status: 'success',
            title: 'Preview build finished',
            command: 'npm run build',
            durationMs: Date.now() - buildStartedAt,
        });
        const distDir = path.join(workDir, 'dist');
        server = await startStaticServer(distDir);
        const address = server.address();
        if (!address || typeof address === 'string')
            throw new Error('Preview server did not bind');
        const url = `http://127.0.0.1:${address.port}/`;
        browser = await launchBrowser();
        const desktopJpegBase64 = await screenshotPage(browser, url, 1280, 800);
        activity?.emit({
            stage: 'visual_qa',
            type: 'screenshot_captured',
            status: 'success',
            title: 'Screenshot captured (desktop 1280×800)',
            detail: `${Math.round((desktopJpegBase64.length * 3) / 4 / 1024)} KB JPEG`,
        });
        let mobileJpegBase64;
        if (process.env.AI_VISUAL_QA_MOBILE === 'true') {
            mobileJpegBase64 = await screenshotPage(browser, url, 390, 844);
            activity?.emit({
                stage: 'visual_qa',
                type: 'screenshot_captured',
                status: 'success',
                title: 'Screenshot captured (mobile 390×844)',
                detail: `${Math.round((mobileJpegBase64.length * 3) / 4 / 1024)} KB JPEG`,
            });
        }
        return { desktopJpegBase64, mobileJpegBase64 };
    }
    finally {
        await browser?.close().catch(() => { });
        await new Promise((resolve) => {
            if (!server)
                return resolve();
            server.close(() => resolve());
        });
        await fs.promises.rm(workDir, { recursive: true, force: true }).catch(() => { });
    }
}
