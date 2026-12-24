import express, { Request, Response } from 'express';
import http from 'http';
import { randomUUID } from 'crypto';
import { Server as SocketIOServer } from 'socket.io';
import { z } from 'zod';
import { PrismaClient } from '@prisma/client';
import { exec } from 'child_process';
import Redis from 'ioredis';
import { ActivityContext, AgentActivityEvent, createActivityContext } from './agentActivity';

const prismaClient = new PrismaClient();
const app = express();
const httpServer = http.createServer(app);
const io = new SocketIOServer(httpServer, {
  cors: { origin: '*' }
});

// --- Agent activity bridge: Redis `agent:<projectId>` <-> Socket.IO rooms ---
// api-server publishes its own events; build-server publishes deploy events
// to the same channels. A single subscriber forwards everything to the
// project's socket room and appends to a capped history list for replay.
const activityPublisher = new Redis(process.env.REDIS_URL || 'redis://redis:6379');
activityPublisher.on('error', () => {});
const activitySubscriber = new Redis(process.env.REDIS_URL || 'redis://redis:6379');
activitySubscriber.on('error', () => {});
activitySubscriber.psubscribe('agent:*', () => {});
activitySubscriber.on('pmessage', (_pattern, _channel, message) => {
  try {
    const event = JSON.parse(message) as AgentActivityEvent;
    if (!event?.projectId || !event?.id) return;
    io.to(`project:${event.projectId}`).emit('agent:activity', event);
    activityPublisher.lpush(`agent:history:${event.projectId}`, message).catch(() => {});
    activityPublisher.ltrim(`agent:history:${event.projectId}`, 0, 299).catch(() => {});
  } catch {
    // ignore malformed activity payloads
  }
});
io.on('connection', (socket) => {
  socket.on('project:join', (payload: unknown) => {
    if (typeof payload === 'string' && payload) {
      socket.join(`project:${payload}`);
    } else if (payload && typeof payload === 'object') {
      const { projectId, generationId } = payload as { projectId?: unknown; generationId?: unknown };
      if (typeof projectId === 'string' && projectId) socket.join(`project:${projectId}`);
      if (typeof generationId === 'string' && generationId) socket.join(`generation:${generationId}`);
    }
  });
});

function publishAgentEvent(event: AgentActivityEvent) {
  // Direct socket emit (works even if Redis is down); the Redis subscriber
  // above re-emits bridged build-server events and writes history.
  // Frontends dedupe by event id, so api-originated events arriving twice
  // (direct + bridged) render once.
  io.to(`project:${event.projectId}`).to(`generation:${event.generationId}`).emit('agent:activity', event);
  activityPublisher.publish(`agent:${event.projectId}`, JSON.stringify(event)).catch(() => {});
}
app.use(express.json({
  verify: (req: any, res, buf) => {
    req.rawBody = buf;
  }
}));
const PORT = 8800;

function normalizeGitUrl(url: string) {
  return url.toLowerCase().trim().replace(/\/+$/, '').replace(/\.git$/, '');
}

app.post('/project', async (req: Request, res: Response) => {
  const schema = z.object({
    name: z.string(),
    gitURL: z.string(),
    branch: z.string().optional().default("main")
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

app.get('/projects', async (_req: Request, res: Response) => {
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
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Failed to fetch projects' });
  }
});

app.get('/project/:id', async (req: Request, res: Response) => {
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
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Failed to fetch project' });
  }
});

async function triggerDeployment(projectId: string) {
  const project = await prismaClient.project.findUnique({ where: { id: projectId } });
  if (!project) throw new Error('project not found');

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
  
  exec(dockerCommand, (error, stdout, stderr) => {
    if (error) console.error("Failed to start Docker container:", error, stderr);
    else console.log(`Successfully started build container. Container ID: ${stdout.trim()}`);
  });

  return `http://${project.subDomain}.localhost:8000`;
}

app.post('/deploy', async (req: Request, res: Response) => {
  const { projectId } = req.body;
  if (!projectId || typeof projectId !== 'string') {
    return res.status(400).json({ error: 'projectId is required and must be a string' });
  }

  try {
    const url = await triggerDeployment(projectId);
    return res.json({ status: 'queued', data: { url } });
  } catch (err: any) {
    console.error(err);
    if (err.message === 'project not found') return res.status(404).json({ error: err.message });
    return res.status(500).json({ error: "Failed to deploy project" });
  }
});

import crypto from 'crypto';

function verifyGitHubSignature(req: any, res: Response, next: any) {
  const signature = req.headers['x-hub-signature-256'];
  const secret = process.env.GITHUB_WEBHOOK_SECRET;
  
  if (!secret) return next(); // Skip if no secret configured

  if (!signature || !req.rawBody) {
    return res.status(401).send("Unauthorized: Missing signature");
  }

  const hmac = crypto.createHmac('sha256', secret);
  const digest = 'sha256=' + hmac.update(req.rawBody).digest('hex');
  
  try {
    if (!crypto.timingSafeEqual(Buffer.from(signature as string), Buffer.from(digest))) {
      return res.status(401).send("Unauthorized: Invalid signature");
    }
  } catch (e) {
    return res.status(401).send("Unauthorized: Signature check failed");
  }
  
  next();
}

app.post('/webhook/github', verifyGitHubSignature, async (req: Request, res: Response) => {
  // We only care about push events
  if (req.headers['x-github-event'] !== 'push') {
    return res.status(200).send("Ignored non-push event");
  }

  const pushBranch = (req.body.ref || '').replace('refs/heads/', '');
  const rawUrl = req.body.repository?.clone_url;
  
  if (!rawUrl) return res.status(400).send("No clone_url found");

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
    } catch (e) {
      console.error(`Webhook deploy failed for ${project.id}:`, e);
    }
  }

  return res.status(200).send(`Triggered ${projectsToDeploy.length} deployments`);
});

import { encryptSecret, decryptSecret } from './cryptoUtils';

app.post('/project/:id/env', async (req: Request, res: Response) => {
  const { id } = req.params;
  const { variables } = req.body;

  if (!variables || typeof variables !== 'object') {
    return res.status(400).json({ error: 'variables object is required' });
  }

  const encryptedRows = [];
  for (const [key, plainTextValue] of Object.entries(variables)) {
    const secret = encryptSecret(String(plainTextValue));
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
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: "Failed to save secrets" });
  }
});

app.get('/internal/projects/:id/secrets', async (req: Request, res: Response) => {
  // In production, verify an internal token here
  const { id } = req.params;

  try {
    const envVars = await prismaClient.environmentVariable.findMany({ where: { projectId: id } });
    const plainTextEnv: Record<string, string> = {};
    
    for (const env of envVars) {
      plainTextEnv[env.key] = decryptSecret(env.value, env.iv, env.authTag); 
    }
    
    return res.json(plainTextEnv);
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: "Failed to retrieve secrets" });
  }
});

import { critiqueDesignWithVision, fixBuildErrorWithAI, fixDesignWithAI, generateReactSite, VisualCritique } from './aiService';
import { capturePageScreenshots } from './screenshotService';
import { auditPaletteAdherence, getPaletteById } from './paletteLibrary';
import { getSandboxProvider } from './sandboxService';

app.post('/ai/generate', async (req: Request, res: Response) => {
  const schema = z.object({
    prompt: z.string().min(3),
    projectId: z.string().optional(),
    name: z.string().optional(),
    provider: z.string().optional(),
    generationId: z.string().uuid().optional()
  });

  const safeParse = schema.safeParse(req.body);
  if (!safeParse.success) {
    return res.status(400).json({ error: safeParse.error });
  }

  const { prompt, projectId, name, provider, generationId: clientGenerationId } = safeParse.data;

  let activity: ActivityContext | undefined;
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
    activity = createActivityContext(clientGenerationId || randomUUID(), project.id, publishAgentEvent);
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

    const result = await generateReactSite(prompt, existingFiles, provider, activity);

    // Run generated code inside InstaBox AI Sandbox (when INSTABOX_API_KEY is configured)
    const sandbox = getSandboxProvider();
    const verification = await sandbox.verifyProjectBuild(
      result.files,
      async (errorLog, currentFiles) => {
        const fixed = await fixBuildErrorWithAI(errorLog, currentFiles, provider, activity);
        return fixed.files;
      },
      activity
    );

    let finalFiles = verification.files;

    // Visual QA loop: screenshot the built site, let a vision model critique
    // the design, and apply at most AI_VISUAL_QA_MAX_FIXES (default 1) fixes
    // while the score improves. Any failure here degrades gracefully and the
    // sandbox-verified files are saved as-is.
    let visualQa:
      | {
          initialScore: number;
          finalScore: number;
          attempts: number;
          summary: string;
          issues: VisualCritique['issues'];
          paletteName?: string;
          paletteAdherence?: number;
        }
      | undefined;
    if (process.env.AI_VISUAL_QA !== 'false') {
      try {
        const parsedMin = Number(process.env.AI_VISUAL_QA_MIN_SCORE);
        const minScore = process.env.AI_VISUAL_QA_MIN_SCORE && Number.isFinite(parsedMin) ? parsedMin : 7;
        const parsedMaxFixes = parseInt(process.env.AI_VISUAL_QA_MAX_FIXES || '1', 10);
        const maxFixes = Number.isNaN(parsedMaxFixes) ? 1 : Math.max(0, parsedMaxFixes);
        const critiquePrompt = `Original user request: ${prompt}\n\nCritique the attached screenshot of the generated website against this request.`;

        // Deterministic palette adherence audit (cheap, no LLM call)
        let paletteAudit: ReturnType<typeof auditPaletteAdherence> | undefined;
        if (result.palette) {
          const paletteDef = getPaletteById(result.palette.id);
          if (paletteDef) {
            paletteAudit = auditPaletteAdherence(finalFiles, paletteDef);
            activity?.emit({
              stage: 'visual_qa',
              type: 'tool_call',
              status: paletteAudit.adherence >= 0.8 ? 'success' : 'warning',
              title: `Palette adherence ${Math.round(paletteAudit.adherence * 100)}% (${paletteDef.name})`,
              detail:
                paletteAudit.offHues.length > 0
                  ? `Off-palette hues: ${paletteAudit.offHues.join(', ')}`
                  : 'All color classes match the selected palette',
            });
          }
        }

        const firstShots = await capturePageScreenshots(finalFiles, activity);
        let critique = await critiqueDesignWithVision(firstShots.desktopJpegBase64, 'image/jpeg', critiquePrompt, activity);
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
          const fixed = await fixDesignWithAI(critique, finalFiles, provider, prompt, activity);
          const fixedShots = await capturePageScreenshots(fixed.files, activity);
          const fixedCritique = await critiqueDesignWithVision(
            fixedShots.desktopJpegBase64,
            'image/jpeg',
            critiquePrompt,
            activity
          );
          if (fixedCritique.score > bestScore) {
            finalFiles = fixed.files;
            bestScore = fixedCritique.score;
          }
          critique = fixedCritique;
          if (fixedCritique.score <= scoreBeforeFix) break;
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
      } catch (err) {
        console.warn('[VisualQA] Skipping visual QA, saving files unverified:', (err as Error).message);
      }
    }

    activity?.emit({
      stage: 'saving',
      type: 'stage_changed',
      status: 'running',
      title: 'Saving project files',
      detail: `${finalFiles.length} file(s)`,
    });

    await prismaClient.$transaction(
      finalFiles.map((file) =>
        prismaClient.projectFile.upsert({
          where: { projectId_path: { projectId: project!.id, path: file.path } },
          update: { content: file.content },
          create: { projectId: project!.id, path: file.path, content: file.content }
        })
      )
    );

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
  } catch (err: any) {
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

app.post('/ai/fix', async (req: Request, res: Response) => {
  const schema = z.object({
    projectId: z.string().min(1),
    errorLog: z.string().min(1),
    provider: z.string().optional(),
    redeploy: z.boolean().optional().default(false),
    generationId: z.string().uuid().optional()
  });

  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error });
  }

  const { projectId, errorLog, provider, redeploy, generationId: clientGenerationId } = parsed.data;

  let activity: ActivityContext | undefined;
  try {
    const existingFiles = await prismaClient.projectFile.findMany({
      where: { projectId },
      select: { path: true, content: true }
    });
    if (existingFiles.length === 0) {
      return res.status(404).json({ error: 'No files found for this project' });
    }

    const fixStartedAt = Date.now();
    activity = createActivityContext(clientGenerationId || randomUUID(), projectId, publishAgentEvent);
    activity.emit({
      stage: 'fixing_build',
      type: 'generation_started',
      status: 'running',
      title: 'Fix started',
      detail: errorLog.slice(0, 200),
    });

    const result = await fixBuildErrorWithAI(errorLog, existingFiles, provider, activity);

    await prismaClient.$transaction(
      result.files.map((file) =>
        prismaClient.projectFile.upsert({
          where: { projectId_path: { projectId, path: file.path } },
          update: { content: file.content },
          create: { projectId, path: file.path, content: file.content }
        })
      )
    );

    let deployUrl: string | undefined;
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
  } catch (err: any) {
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

app.get('/ai/projects/:id/files', async (req: Request, res: Response) => {
  const { id } = req.params;
  try {
    const files = await prismaClient.projectFile.findMany({
      where: { projectId: id },
      select: { path: true, content: true, updatedAt: true },
      orderBy: { path: 'asc' }
    });
    return res.json({ status: 'success', data: { files } });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Failed to retrieve project files' });
  }
});

app.get('/internal/projects/:id/files', async (req: Request, res: Response) => {
  const { id } = req.params;
  try {
    const files = await prismaClient.projectFile.findMany({
      where: { projectId: id },
      select: { path: true, content: true }
    });
    return res.json({ files });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Failed to retrieve internal project files' });
  }
});

app.patch('/internal/deployments/:id/status', async (req: Request, res: Response) => {
  const { id } = req.params;
  const schema = z.object({
    status: z.enum(['QUEUED', 'IN_PROGRESS', 'READY', 'FAIL'])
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
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Failed to update deployment status' });
  }
});

app.get('/logs/:projectId', async (req: Request, res: Response) => {
  const { projectId } = req.params;
  const channel = `logs:${projectId}`;

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  res.write(': connected\n\n');

  const sub = new Redis(process.env.REDIS_URL || 'redis://redis:6379');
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
    } catch {
      sub.disconnect();
    }
  });
});

app.get('/agent/:projectId/history', async (req: Request, res: Response) => {
  const { projectId } = req.params;
  try {
    const raw = await activityPublisher.lrange(`agent:history:${projectId}`, 0, 299);
    const events: AgentActivityEvent[] = [];
    for (const item of raw) {
      try {
        const parsed = JSON.parse(item) as AgentActivityEvent;
        if (parsed?.id) events.push(parsed);
      } catch {
        // skip malformed history entries
      }
    }
    events.reverse(); // stored newest-first via lpush; return chronological
    return res.json({ status: 'success', data: { events } });
  } catch (err) {
    console.error(err);
    return res.status(500).json({ error: 'Failed to retrieve agent activity history' });
  }
});

async function startServer() {
  try {
    await prismaClient.$connect();
    console.log('✅ Database connected successfully!');
  } catch (err) {
    console.error('❌ Database connection FAILED:', (err as Error).message);
    process.exit(1);
  }

  httpServer.listen(PORT, () => {
    console.log(`🚀 Server is running at http://localhost:${PORT}`);
  });
}

startServer();