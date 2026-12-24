"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const http_1 = __importDefault(require("http"));
const crypto_1 = require("crypto");
const socket_io_1 = require("socket.io");
const zod_1 = require("zod");
const client_1 = require("@prisma/client");
const child_process_1 = require("child_process");
const ioredis_1 = __importDefault(require("ioredis"));
const agentActivity_1 = require("./agentActivity");
const prismaClient = new client_1.PrismaClient();
const app = (0, express_1.default)();
const httpServer = http_1.default.createServer(app);
const io = new socket_io_1.Server(httpServer, {
    cors: { origin: '*' }
});
// --- Agent activity bridge: Redis `agent:<projectId>` <-> Socket.IO rooms ---
// api-server publishes its own events; build-server publishes deploy events
// to the same channels. A single subscriber forwards everything to the
// project's socket room and appends to a capped history list for replay.
const activityPublisher = new ioredis_1.default(process.env.REDIS_URL || 'redis://redis:6379');
activityPublisher.on('error', () => { });
const activitySubscriber = new ioredis_1.default(process.env.REDIS_URL || 'redis://redis:6379');
activitySubscriber.on('error', () => { });
activitySubscriber.psubscribe('agent:*', () => { });
activitySubscriber.on('pmessage', (_pattern, _channel, message) => {
    try {
        const event = JSON.parse(message);
        if (!event?.projectId || !event?.id)
            return;
        io.to(`project:${event.projectId}`).emit('agent:activity', event);
        activityPublisher.lpush(`agent:history:${event.projectId}`, message).catch(() => { });
        activityPublisher.ltrim(`agent:history:${event.projectId}`, 0, 299).catch(() => { });
    }
    catch {
        // ignore malformed activity payloads
    }
});
io.on('connection', (socket) => {
    socket.on('project:join', (payload) => {
        if (typeof payload === 'string' && payload) {
            socket.join(`project:${payload}`);
        }
        else if (payload && typeof payload === 'object') {
            const { projectId, generationId } = payload;
            if (typeof projectId === 'string' && projectId)
                socket.join(`project:${projectId}`);
            if (typeof generationId === 'string' && generationId)
                socket.join(`generation:${generationId}`);
        }
    });
});
function publishAgentEvent(event) {
    // Direct socket emit (works even if Redis is down); the Redis subscriber
    // above re-emits bridged build-server events and writes history.
    // Frontends dedupe by event id, so api-originated events arriving twice
    // (direct + bridged) render once.
    io.to(`project:${event.projectId}`).to(`generation:${event.generationId}`).emit('agent:activity', event);
    activityPublisher.publish(`agent:${event.projectId}`, JSON.stringify(event)).catch(() => { });
}
app.use(express_1.default.json({
    verify: (req, res, buf) => {
        req.rawBody = buf;
    }
}));
const PORT = 8800;
function normalizeGitUrl(url) {
    return url.toLowerCase().trim().replace(/\/+$/, '').replace(/\.git$/, '');
}
app.post('/project', async (req, res) => {
    const schema = zod_1.z.object({
        name: zod_1.z.string(),
        gitURL: zod_1.z.string(),
        branch: zod_1.z.string().optional().default("main")
    });
    const safeParseResult = schema.safeParse(req.body);
    if (safeParseResult.error) {
        return res.status(400).json({ error: safeParseResult.error });
    }
    const { name, gitURL, branch } = safeParseResult.data;
    const generateSlug = () => Math.random().toString(36).substring(2, 7);
    const normalizedGitURL = normalizeGitUrl(gitURL);
    const project = await prismaClient.project.create({
        data: {
            name,
            gitURL,
            normalizedGitURL,
            branch,
            subDomain: generateSlug()
        }
    });
    return res.json({ status: 'success', data: { project } });
});
app.get('/projects', async (_req, res) => {
    try {
        const projects = await prismaClient.project.findMany({
            orderBy: { createdAT: 'desc' },
            include: {
                deployments: {
                    take: 1,
                    orderBy: { id: 'desc' }
                },
                _count: { select: { deployments: true } }
            }
        });
        return res.json({ status: 'success', data: { projects } });
    }
    catch (err) {
        console.error(err);
        return res.status(500).json({ error: 'Failed to fetch projects' });
    }
});
app.get('/project/:id', async (req, res) => {
    const { id } = req.params;
    try {
        const project = await prismaClient.project.findUnique({
            where: { id },
            include: {
                deployments: {
                    take: 10,
                    orderBy: { id: 'desc' }
                }
            }
        });
        if (!project) {
            return res.status(404).json({ error: 'Project not found' });
        }
        return res.json({ status: 'success', data: { project } });
    }
    catch (err) {
        console.error(err);
        return res.status(500).json({ error: 'Failed to fetch project' });
    }
});
async function triggerDeployment(projectId) {
    const project = await prismaClient.project.findUnique({ where: { id: projectId } });
    if (!project)
        throw new Error('project not found');
    const deployment = await prismaClient.deployment.create({
        data: { project: { connect: { id: projectId } } }
    });
    const dockerNetwork = process.env.DOCKER_NETWORK || 'vercelserver_default';
    const dockerCommand = `docker run -d \
    --network ${dockerNetwork} \
    -v /var/run/docker.sock:/var/run/docker.sock \
    -e PROJECT_NAME="${project.name}" \
    -e SOURCE_TYPE="${project.sourceType}" \
    -e GIT_URL="${project.gitURL || ''}" \
    -e PROJECT_ID="${projectId}" \
    -e SUBDOMAIN="${project.subDomain}" \
    -e DEPLOYMENT="${deployment.id}" \
    -e ACCESSKEY_ID="${process.env.ACCESSKEY || ''}" \
    -e SECRET_ACCESSKEY="${process.env.SECRETKEY || ''}" \
    -e S3_BUCKET="${process.env.BUCKET_NAME || 'vercel-clone-590183880281-ap-south-1-an'}" \
    -e REDIS_URL="${process.env.REDIS_URL || ''}" \
    vercel-clone-builder`;
    console.log("TRIGGERING BUILD CONTAINER WITH COMMAND:\n", dockerCommand);
    (0, child_process_1.exec)(dockerCommand, (error, stdout, stderr) => {
        if (error)
            console.error("Failed to start Docker container:", error, stderr);
        else
            console.log(`Successfully started build container. Container ID: ${stdout.trim()}`);
    });
    return `http://${project.subDomain}.localhost:8000`;
}
app.post('/deploy', async (req, res) => {
    const { projectId } = req.body;
    if (!projectId || typeof projectId !== 'string') {
        return res.status(400).json({ error: 'projectId is required and must be a string' });
    }
    try {
        const url = await triggerDeployment(projectId);
        return res.json({ status: 'queued', data: { url } });
    }
    catch (err) {
        console.error(err);
        if (err.message === 'project not found')
            return res.status(404).json({ error: err.message });
        return res.status(500).json({ error: "Failed to deploy project" });
    }
});
const crypto_2 = __importDefault(require("crypto"));
function verifyGitHubSignature(req, res, next) {
    const signature = req.headers['x-hub-signature-256'];
    const secret = process.env.GITHUB_WEBHOOK_SECRET;
    if (!secret)
        return next(); // Skip if no secret configured
    if (!signature || !req.rawBody) {
        return res.status(401).send("Unauthorized: Missing signature");
    }
    const hmac = crypto_2.default.createHmac('sha256', secret);
    const digest = 'sha256=' + hmac.update(req.rawBody).digest('hex');
    try {
        if (!crypto_2.default.timingSafeEqual(Buffer.from(signature), Buffer.from(digest))) {
            return res.status(401).send("Unauthorized: Invalid signature");
        }
    }
    catch (e) {
        return res.status(401).send("Unauthorized: Signature check failed");
    }
    next();
}
app.post('/webhook/github', verifyGitHubSignature, async (req, res) => {
    // We only care about push events
    if (req.headers['x-github-event'] !== 'push') {
        return res.status(200).send("Ignored non-push event");
    }
    const pushBranch = (req.body.ref || '').replace('refs/heads/', '');
    const rawUrl = req.body.repository?.clone_url;
    if (!rawUrl)
        return res.status(400).send("No clone_url found");
    const matchUrl = normalizeGitUrl(rawUrl);
    const projects = await prismaClient.project.findMany({
        where: { normalizedGitURL: matchUrl }
    });
    const projectsToDeploy = projects.filter(p => p.branch === pushBranch);
    if (projectsToDeploy.length === 0) {
        return res.status(200).send("Ignored: No matching project or branch");
    }
    for (const project of projectsToDeploy) {
        try {
            await triggerDeployment(project.id);
        }
        catch (e) {
            console.error(`Webhook deploy failed for ${project.id}:`, e);
        }
    }
    return res.status(200).send(`Triggered ${projectsToDeploy.length} deployments`);
});
const cryptoUtils_1 = require("./cryptoUtils");
app.post('/project/:id/env', async (req, res) => {
    const { id } = req.params;
    const { variables } = req.body;
    if (!variables || typeof variables !== 'object') {
        return res.status(400).json({ error: 'variables object is required' });
    }
    const encryptedRows = [];
    for (const [key, plainTextValue] of Object.entries(variables)) {
        const secret = (0, cryptoUtils_1.encryptSecret)(String(plainTextValue));
        encryptedRows.push({
            projectId: id,
            key: key,
            value: secret.value,
            iv: secret.iv,
            authTag: secret.authTag
        });
    }
    try {
        await prismaClient.environmentVariable.createMany({
            data: encryptedRows,
            skipDuplicates: true
        });
        return res.json({ message: "Secrets securely encrypted and saved!" });
    }
    catch (err) {
        console.error(err);
        return res.status(500).json({ error: "Failed to save secrets" });
    }
});
app.get('/internal/projects/:id/secrets', async (req, res) => {
    // In production, verify an internal token here
    const { id } = req.params;
    try {
        const envVars = await prismaClient.environmentVariable.findMany({ where: { projectId: id } });
        const plainTextEnv = {};
        for (const env of envVars) {
            plainTextEnv[env.key] = (0, cryptoUtils_1.decryptSecret)(env.value, env.iv, env.authTag);
        }
        return res.json(plainTextEnv);
    }
    catch (err) {
        console.error(err);
        return res.status(500).json({ error: "Failed to retrieve secrets" });
    }
});
const aiService_1 = require("./aiService");
const screenshotService_1 = require("./screenshotService");
const paletteLibrary_1 = require("./paletteLibrary");
const sandboxService_1 = require("./sandboxService");
app.post('/ai/generate', async (req, res) => {
    const schema = zod_1.z.object({
        prompt: zod_1.z.string().min(3),
        projectId: zod_1.z.string().optional(),
        name: zod_1.z.string().optional(),
        provider: zod_1.z.string().optional(),
        generationId: zod_1.z.string().uuid().optional()
    });
    const safeParse = schema.safeParse(req.body);
    if (!safeParse.success) {
        return res.status(400).json({ error: safeParse.error });
    }
    const { prompt, projectId, name, provider, generationId: clientGenerationId } = safeParse.data;
    let activity;
    try {
        let project = projectId
            ? await prismaClient.project.findUnique({ where: { id: projectId } })
            : null;
        if (projectId && !project) {
            return res.status(404).json({ error: 'Project not found' });
        }
        if (!project) {
            const generateSlug = () => Math.random().toString(36).substring(2, 7);
            project = await prismaClient.project.create({
                data: {
                    name: name || `ai-site-${generateSlug()}`,
                    sourceType: 'AI',
                    subDomain: generateSlug()
                }
            });
        }
        const existingFiles = await prismaClient.projectFile.findMany({
            where: { projectId: project.id },
            select: { path: true, content: true }
        });
        const generationStartedAt = Date.now();
        activity = (0, agentActivity_1.createActivityContext)(clientGenerationId || (0, crypto_1.randomUUID)(), project.id, publishAgentEvent);
        activity.emit({
            stage: 'queued',
            type: 'generation_started',
            status: 'running',
            title: 'Generation started',
            detail: prompt.slice(0, 200),
        });
        activity.emit({
            stage: 'generating',
            type: 'stage_changed',
            status: 'running',
            title: existingFiles.length > 0 ? 'Editing your existing project' : 'Creating a new project',
            detail: existingFiles.length > 0 ? `${existingFiles.length} existing file(s) loaded` : 'Starting from the base template',
        });
        const result = await (0, aiService_1.generateReactSite)(prompt, existingFiles, provider, activity);
        // Run generated code inside InstaBox AI Sandbox (when INSTABOX_API_KEY is configured)
        const sandbox = (0, sandboxService_1.getSandboxProvider)();
        const verification = await sandbox.verifyProjectBuild(result.files, async (errorLog, currentFiles) => {
            const fixed = await (0, aiService_1.fixBuildErrorWithAI)(errorLog, currentFiles, provider, activity);
            return fixed.files;
        }, activity);
        let finalFiles = verification.files;
        // Visual QA loop: screenshot the built site, let a vision model critique
        // the design, and apply at most AI_VISUAL_QA_MAX_FIXES (default 1) fixes
        // while the score improves. Any failure here degrades gracefully and the
        // sandbox-verified files are saved as-is.
        let visualQa;
        if (process.env.AI_VISUAL_QA !== 'false') {
            try {
                const parsedMin = Number(process.env.AI_VISUAL_QA_MIN_SCORE);
                const minScore = process.env.AI_VISUAL_QA_MIN_SCORE && Number.isFinite(parsedMin) ? parsedMin : 7;
                const parsedMaxFixes = parseInt(process.env.AI_VISUAL_QA_MAX_FIXES || '1', 10);
                const maxFixes = Number.isNaN(parsedMaxFixes) ? 1 : Math.max(0, parsedMaxFixes);
                const critiquePrompt = `Original user request: ${prompt}\n\nCritique the attached screenshot of the generated website against this request.`;
                // Deterministic palette adherence audit (cheap, no LLM call)
                let paletteAudit;
                if (result.palette) {
                    const paletteDef = (0, paletteLibrary_1.getPaletteById)(result.palette.id);
                    if (paletteDef) {
                        paletteAudit = (0, paletteLibrary_1.auditPaletteAdherence)(finalFiles, paletteDef);
                        activity?.emit({
                            stage: 'visual_qa',
                            type: 'tool_call',
                            status: paletteAudit.adherence >= 0.8 ? 'success' : 'warning',
                            title: `Palette adherence ${Math.round(paletteAudit.adherence * 100)}% (${paletteDef.name})`,
                            detail: paletteAudit.offHues.length > 0
                                ? `Off-palette hues: ${paletteAudit.offHues.join(', ')}`
                                : 'All color classes match the selected palette',
                        });
                    }
                }
                const firstShots = await (0, screenshotService_1.capturePageScreenshots)(finalFiles, activity);
                let critique = await (0, aiService_1.critiqueDesignWithVision)(firstShots.desktopJpegBase64, 'image/jpeg', critiquePrompt, activity);
                if (paletteAudit && paletteAudit.adherence < 0.8 && result.palette) {
                    critique.issues.unshift({
                        severity: 'medium',
                        element: 'Color palette adherence',
                        problem: `Only ${Math.round(paletteAudit.adherence * 100)}% of color classes follow the selected ${result.palette.name} palette${paletteAudit.offHues.length ? ` (off-palette hues: ${paletteAudit.offHues.join(', ')})` : ''}.`,
                        fix: `Replace off-palette color classes with tokens from the ${result.palette.name} palette.`,
                    });
                }
                const initialScore = critique.score;
                let bestScore = critique.score;
                let attempts = 0;
                while (critique.score < minScore && attempts < maxFixes) {
                    attempts++;
                    const scoreBeforeFix = critique.score;
                    const fixed = await (0, aiService_1.fixDesignWithAI)(critique, finalFiles, provider, prompt, activity);
                    const fixedShots = await (0, screenshotService_1.capturePageScreenshots)(fixed.files, activity);
                    const fixedCritique = await (0, aiService_1.critiqueDesignWithVision)(fixedShots.desktopJpegBase64, 'image/jpeg', critiquePrompt, activity);
                    if (fixedCritique.score > bestScore) {
                        finalFiles = fixed.files;
                        bestScore = fixedCritique.score;
                    }
                    critique = fixedCritique;
                    if (fixedCritique.score <= scoreBeforeFix)
                        break;
                }
                visualQa = {
                    initialScore,
                    finalScore: bestScore,
                    attempts,
                    summary: critique.summary,
                    issues: critique.issues,
                    paletteName: result.palette?.name,
                    paletteAdherence: paletteAudit?.adherence,
                };
            }
            catch (err) {
                console.warn('[VisualQA] Skipping visual QA, saving files unverified:', err.message);
            }
        }
        activity?.emit({
            stage: 'saving',
            type: 'stage_changed',
            status: 'running',
            title: 'Saving project files',
            detail: `${finalFiles.length} file(s)`,
        });
        await prismaClient.$transaction(finalFiles.map((file) => prismaClient.projectFile.upsert({
            where: { projectId_path: { projectId: project.id, path: file.path } },
            update: { content: file.content },
            create: { projectId: project.id, path: file.path, content: file.content }
        })));
        activity?.emit({
            stage: 'done',
            type: 'generation_completed',
            status: 'success',
            title: 'Website generated',
            detail: `${finalFiles.length} files · ${result.provider}${verification.verified ? ' · sandbox verified' : ''}${visualQa ? ` · visual QA ${visualQa.initialScore}→${visualQa.finalScore}/10` : ''}`,
            provider: result.provider,
            durationMs: Date.now() - generationStartedAt,
        });
        return res.json({
            status: 'success',
            data: {
                projectId: project.id,
                subDomain: project.subDomain,
                summary: result.summary,
                provider: result.provider,
                sandboxVerified: verification.verified,
                sandboxProvider: verification.sandboxProvider,
                visualQa,
                files: finalFiles
            }
        });
    }
    catch (err) {
        activity?.emit({
            stage: 'failed',
            type: 'generation_failed',
            status: 'error',
            title: 'Generation failed',
            detail: String(err.message || err).slice(0, 300),
        });
        console.error('AI generation failed:', err);
        return res.status(500).json({ error: err.message || 'AI generation failed' });
    }
});
app.post('/ai/fix', async (req, res) => {
    const schema = zod_1.z.object({
        projectId: zod_1.z.string().min(1),
        errorLog: zod_1.z.string().min(1),
        provider: zod_1.z.string().optional(),
        redeploy: zod_1.z.boolean().optional().default(false),
        generationId: zod_1.z.string().uuid().optional()
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ error: parsed.error });
    }
    const { projectId, errorLog, provider, redeploy, generationId: clientGenerationId } = parsed.data;
    let activity;
    try {
        const existingFiles = await prismaClient.projectFile.findMany({
            where: { projectId },
            select: { path: true, content: true }
        });
        if (existingFiles.length === 0) {
            return res.status(404).json({ error: 'No files found for this project' });
        }
        const fixStartedAt = Date.now();
        activity = (0, agentActivity_1.createActivityContext)(clientGenerationId || (0, crypto_1.randomUUID)(), projectId, publishAgentEvent);
        activity.emit({
            stage: 'fixing_build',
            type: 'generation_started',
            status: 'running',
            title: 'Fix started',
            detail: errorLog.slice(0, 200),
        });
        const result = await (0, aiService_1.fixBuildErrorWithAI)(errorLog, existingFiles, provider, activity);
        await prismaClient.$transaction(result.files.map((file) => prismaClient.projectFile.upsert({
            where: { projectId_path: { projectId, path: file.path } },
            update: { content: file.content },
            create: { projectId, path: file.path, content: file.content }
        })));
        let deployUrl;
        if (redeploy) {
            deployUrl = await triggerDeployment(projectId);
        }
        activity?.emit({
            stage: 'done',
            type: 'generation_completed',
            status: 'success',
            title: 'Fix applied',
            detail: result.summary,
            provider: result.provider,
            durationMs: Date.now() - fixStartedAt,
        });
        return res.json({
            status: 'success',
            data: {
                projectId,
                summary: result.summary,
                provider: result.provider,
                files: result.files,
                deployUrl
            }
        });
    }
    catch (err) {
        activity?.emit({
            stage: 'failed',
            type: 'generation_failed',
            status: 'error',
            title: 'Fix failed',
            detail: String(err.message || err).slice(0, 300),
        });
        console.error('AI fix failed:', err);
        return res.status(500).json({ error: err.message || 'AI fix failed' });
    }
});
app.get('/ai/projects/:id/files', async (req, res) => {
    const { id } = req.params;
    try {
        const files = await prismaClient.projectFile.findMany({
            where: { projectId: id },
            select: { path: true, content: true, updatedAt: true },
            orderBy: { path: 'asc' }
        });
        return res.json({ status: 'success', data: { files } });
    }
    catch (err) {
        console.error(err);
        return res.status(500).json({ error: 'Failed to retrieve project files' });
    }
});
app.get('/internal/projects/:id/files', async (req, res) => {
    const { id } = req.params;
    try {
        const files = await prismaClient.projectFile.findMany({
            where: { projectId: id },
            select: { path: true, content: true }
        });
        return res.json({ files });
    }
    catch (err) {
        console.error(err);
        return res.status(500).json({ error: 'Failed to retrieve internal project files' });
    }
});
app.patch('/internal/deployments/:id/status', async (req, res) => {
    const { id } = req.params;
    const schema = zod_1.z.object({
        status: zod_1.z.enum(['QUEUED', 'IN_PROGRESS', 'READY', 'FAIL'])
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
        return res.status(400).json({ error: parsed.error });
    }
    try {
        const deployment = await prismaClient.deployment.update({
            where: { id },
            data: { status: parsed.data.status }
        });
        io.emit('deployment:status', {
            deploymentId: deployment.id,
            projectId: deployment.projectId,
            status: deployment.status
        });
        return res.json({ status: 'success', data: { deployment } });
    }
    catch (err) {
        console.error(err);
        return res.status(500).json({ error: 'Failed to update deployment status' });
    }
});
app.get('/logs/:projectId', async (req, res) => {
    const { projectId } = req.params;
    const channel = `logs:${projectId}`;
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();
    res.write(': connected\n\n');
    const sub = new ioredis_1.default(process.env.REDIS_URL || 'redis://redis:6379');
    const heartbeat = setInterval(() => {
        res.write(': ping\n\n');
    }, 25000);
    sub.subscribe(channel, (err) => {
        if (err) {
            console.error(`Failed to subscribe to ${channel}:`, err);
        }
    });
    sub.on('message', (_chan, message) => {
        const payload = JSON.stringify({
            log: message,
            timestamp: new Date().toISOString()
        });
        res.write(`data: ${payload}\n\n`);
    });
    req.on('close', async () => {
        clearInterval(heartbeat);
        try {
            await sub.unsubscribe(channel);
            await sub.quit();
        }
        catch {
            sub.disconnect();
        }
    });
});
app.get('/agent/:projectId/history', async (req, res) => {
    const { projectId } = req.params;
    try {
        const raw = await activityPublisher.lrange(`agent:history:${projectId}`, 0, 299);
        const events = [];
        for (const item of raw) {
            try {
                const parsed = JSON.parse(item);
                if (parsed?.id)
                    events.push(parsed);
            }
            catch {
                // skip malformed history entries
            }
        }
        events.reverse(); // stored newest-first via lpush; return chronological
        return res.json({ status: 'success', data: { events } });
    }
    catch (err) {
        console.error(err);
        return res.status(500).json({ error: 'Failed to retrieve agent activity history' });
    }
});
async function startServer() {
    try {
        await prismaClient.$connect();
        console.log('✅ Database connected successfully!');
    }
    catch (err) {
        console.error('❌ Database connection FAILED:', err.message);
        process.exit(1);
    }
    httpServer.listen(PORT, () => {
        console.log(`🚀 Server is running at http://localhost:${PORT}`);
    });
}
startServer();
