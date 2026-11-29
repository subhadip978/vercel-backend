import express, { Request, Response } from 'express';
import { z } from 'zod';
import { PrismaClient } from '@prisma/client';
import { exec } from 'child_process';

const prismaClient = new PrismaClient();
const app = express();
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

import { generateReactSite } from './aiService';

app.post('/ai/generate', async (req: Request, res: Response) => {
  const schema = z.object({
    prompt: z.string().min(3),
    projectId: z.string().optional(),
    name: z.string().optional(),
    provider: z.string().optional()
  });

  const safeParse = schema.safeParse(req.body);
  if (!safeParse.success) {
    return res.status(400).json({ error: safeParse.error });
  }

  const { prompt, projectId, name, provider } = safeParse.data;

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

    const result = await generateReactSite(prompt, existingFiles, provider);

    await prismaClient.$transaction(
      result.files.map((file) =>
        prismaClient.projectFile.upsert({
          where: { projectId_path: { projectId: project!.id, path: file.path } },
          update: { content: file.content },
          create: { projectId: project!.id, path: file.path, content: file.content }
        })
      )
    );

    return res.json({
      status: 'success',
      data: {
        projectId: project.id,
        subDomain: project.subDomain,
        summary: result.summary,
        provider: result.provider,
        files: result.files
      }
    });
  } catch (err: any) {
    console.error('AI generation failed:', err);
    return res.status(500).json({ error: err.message || 'AI generation failed' });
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

async function startServer() {
  try {
    await prismaClient.$connect();
    console.log('✅ Database connected successfully!');
  } catch (err) {
    console.error('❌ Database connection FAILED:', (err as Error).message);
    process.exit(1);
  }

  app.listen(PORT, () => {
    console.log(`🚀 Server is running at http://localhost:${PORT}`);
  });
}

startServer();