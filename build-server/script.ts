import { exec } from 'child_process';
import path from 'path';
import fs from 'fs';
import { S3Client, PutObjectCommand } from '@aws-sdk/client-s3';
import mime from 'mime-types';
import Redis from 'ioredis';
import { detectFramework } from './src/detect';
import { generateDockerfile } from './src/generate';
import { buildDockerImage, notifyDeployEngine } from './src/build';

const PROJECT_ID = process.env.PROJECT_ID || '';
const SUBDOMAIN = process.env.SUBDOMAIN || '';
const DEPLOYMENT_ID = process.env.DEPLOYMENT || '';

const publisher = new Redis(process.env.REDIS_URL || '');

async function updateDeploymentStatus(status: 'IN_PROGRESS' | 'READY' | 'FAIL'): Promise<void> {
  if (!DEPLOYMENT_ID) return;
  try {
    await fetch(`http://api-server:8800/internal/deployments/${DEPLOYMENT_ID}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status })
    });
  } catch (err) {
    console.error(`Failed to update deployment status to ${status}:`, err);
  }
}

async function publishLog(logMessage: string): Promise<void> {
  publisher.publish(`logs:${PROJECT_ID}`, logMessage);
}

// Structured agent activity events (consumed by api-server's Redis ->
// Socket.IO bridge and rendered in the live activity panel). The legacy
// plain-text log channel above is unchanged for existing SSE consumers.
function publishActivity(
  stage: string,
  type: string,
  title: string,
  detail?: string,
  status: string = 'running',
  extra: Record<string, unknown> = {}
): void {
  const event = {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
    generationId: DEPLOYMENT_ID,
    projectId: PROJECT_ID,
    timestamp: Date.now(),
    stage,
    type,
    status,
    title,
    detail,
    ...extra,
  };
  publisher.publish(`agent:${PROJECT_ID}`, JSON.stringify(event)).catch(() => {});
}

const s3Client = new S3Client({
  region: 'ap-south-1',
  credentials: {
    accessKeyId: process.env.ACCESSKEY_ID || '',
    secretAccessKey: process.env.SECRET_ACCESSKEY || ''
  }
});

async function runStaticReactBuild(outdirpath: string) {
  return new Promise<void>((resolve, reject) => {
    const buildStartedAt = Date.now();
    publishActivity('deploying', 'command_started', 'Installing & building', undefined, 'running', {
      command: 'npm install && npm run build',
    });
    const buildProcess = exec(`cd ${outdirpath} && npm install && npm run build`);

    buildProcess.stdout?.on('data', (data) => {
      const msg = data.toString();
      console.log(msg);
      publishLog(msg);
    });

    buildProcess.stderr?.on('data', (data) => {
      const msg = data.toString();
      console.error(msg);
      publishLog(`ERROR: ${msg}`);
    });

    buildProcess.on('close', async (code) => {
      console.log(`Build complete with code ${code}..............`);
      await publishLog(`Build completed with code ${code}`);
      publishActivity(
        'deploying',
        'command_finished',
        code === 0 ? 'Build finished' : 'Build failed',
        `Exit code ${code}`,
        code === 0 ? 'success' : 'error',
        { command: 'npm run build', durationMs: Date.now() - buildStartedAt }
      );

      if (code !== 0) {
        await publishLog('Build failed. Aborting upload.');
        return reject(new Error('Build failed'));
      }

      const distFolderPath = path.join(outdirpath, 'dist');
      let distFolderContents: string[] = [];
      try {
        distFolderContents = fs.readdirSync(distFolderPath, { recursive: true }) as string[];
      } catch (err: unknown) {
        await publishLog("Failed to read build output directory. Did the build create a 'dist' folder?");
        return reject(err);
      }

      publishLog("Uploading build output to S3 ................");

      for (const filePath of distFolderContents) {
        const fullFilePath = path.join(distFolderPath, filePath);
        if (fs.lstatSync(fullFilePath).isDirectory()) continue;

        const s3Key = filePath.replace(/\\/g, '/');
        const command = new PutObjectCommand({
          Bucket: process.env.S3_BUCKET || 'vercel-clone',
          Key: `__outputs/${SUBDOMAIN}/${s3Key}`,
          Body: fs.createReadStream(fullFilePath),
          ContentType: mime.lookup(fullFilePath) || 'application/octet-stream'	
        });

        await s3Client.send(command);
        publishActivity(
          'deploying',
          'file_modified',
          `Uploaded ${s3Key} to S3`,
          `__outputs/${SUBDOMAIN}/${s3Key}`,
          'success',
          { file: `__outputs/${SUBDOMAIN}/${s3Key}` }
        );
      }
      
      resolve();
    });
  });
}

async function fetchAIFilesToOutput(projectId: string, outdirpath: string): Promise<void> {
  await publishLog(`Fetching AI-generated files for project ${projectId}...`);
  const res = await fetch(`http://api-server:8800/internal/projects/${projectId}/files`);
  if (!res.ok) {
    throw new Error(`Failed to fetch AI files: HTTP ${res.status}`);
  }

  const data = (await res.json()) as { files?: Array<{ path: string; content: string }> };
  const files = data.files || [];
  if (files.length === 0) {
    throw new Error('No AI-generated files found for this project');
  }

  for (const file of files) {
    const safeRelativePath = file.path.replace(/^\/+/, '');
    const targetPath = path.join(outdirpath, safeRelativePath);
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    fs.writeFileSync(targetPath, file.content, 'utf8');
  }

  await publishLog(`Restored ${files.length} AI-generated files into workspace.`);
}

async function init(): Promise<void> {
  try {
    console.log('Executing script.ts');
    await updateDeploymentStatus('IN_PROGRESS');
    await publishLog('Build started ............');
    publishActivity(
      'deploying',
      'stage_changed',
      process.env.SOURCE_TYPE === 'AI' ? 'Build started — AI project' : 'Build started',
      process.env.SOURCE_TYPE === 'AI' ? 'Preparing AI-generated files' : 'Preparing build workspace'
    );

    const outdirpath = path.join(__dirname, '../output');

    if (process.env.SOURCE_TYPE === 'AI') {
      await fetchAIFilesToOutput(PROJECT_ID, outdirpath);
    }
    
    // 1. Detect Framework
    const framework = detectFramework(outdirpath);
    await publishLog(`Detected Framework: ${framework}`);
    publishActivity('deploying', 'stage_changed', `Framework detected: ${framework}`, undefined, 'success');

    // 2. Fetch Secrets from API Server
    let envVars: Record<string, string> = {};
    try {
      await publishLog(`Fetching encrypted secrets for project ${PROJECT_ID}...`);
      // Use the internal vercelserver_default network to contact api-server
      const res = await fetch(`http://api-server:8800/internal/projects/${PROJECT_ID}/secrets`);
      if (res.ok) {
        envVars = await res.json();
        
        if (Object.keys(envVars).length > 0) {
          let envFileContent = "";
          for (const [key, value] of Object.entries(envVars)) {
            envFileContent += `${key}=${value}\n`;
          }
          fs.writeFileSync(path.join(outdirpath, '.env'), envFileContent);
          await publishLog(`Injected ${Object.keys(envVars).length} secrets into build environment.`);
          publishActivity(
            'deploying',
            'tool_call',
            `Injected ${Object.keys(envVars).length} env secrets`,
            'Values never leave the build container',
            'success'
          );
        }
      }
    } catch (e) {
      await publishLog(`Note: Could not fetch secrets (${(e as Error).message})`);
    }

    if (framework === 'REACT_STATIC') {
      // ➔ STATIC S3 PIPELINE
      await publishLog('Routing to S3 Static Pipeline...');
      publishActivity('deploying', 'stage_changed', 'Routing to static S3 pipeline', undefined, 'success');
      await runStaticReactBuild(outdirpath);
    } else {
      // ➔ DYNAMIC DOCKER PIPELINE
      await publishLog('Routing to Dynamic Docker Pipeline...');
      publishActivity('deploying', 'stage_changed', 'Routing to dynamic Docker pipeline', framework, 'success');

      // Generate Dockerfile
      const exposedPort = generateDockerfile(framework, outdirpath);
      await publishLog(`Generated Dockerfile for ${framework} on port ${exposedPort}`);
      publishActivity('deploying', 'file_created', `Generated Dockerfile for ${framework}`, `Port ${exposedPort}`, 'success', {
        file: 'Dockerfile',
      });

      // Build Image
      const imageName = `vercel-clone-project-${SUBDOMAIN}`;
      publishActivity('deploying', 'command_started', 'Building Docker image', imageName, 'running', {
        command: `docker build -t ${imageName} .`,
      });
      const dockerStartedAt = Date.now();
      await buildDockerImage(outdirpath, imageName, publishLog);
      publishActivity('deploying', 'command_finished', 'Docker image built', imageName, 'success', {
        command: `docker build -t ${imageName} .`,
        durationMs: Date.now() - dockerStartedAt,
      });

      // Notify Engine
      publishActivity('deploying', 'command_started', 'Deploying container via deploy-engine', `${imageName} -> ${SUBDOMAIN}:${exposedPort}`, 'running', {
        command: 'POST http://ingress-api:9080/deploy',
      });
      await notifyDeployEngine(imageName, SUBDOMAIN, exposedPort, publishLog, envVars);
      publishActivity('deploying', 'command_finished', 'Container deployed', SUBDOMAIN, 'success', {
        command: 'POST /deploy (deploy-engine)',
      });
    }

    await updateDeploymentStatus('READY');
    await publishLog("Deployment completed --------------");
    publishActivity('done', 'generation_completed', 'Deployment completed', `${framework} · ${SUBDOMAIN}`, 'success');
    setTimeout(() => process.exit(0), 500);

  } catch (err: unknown) {
    console.error("Init failed:", err);
    await updateDeploymentStatus('FAIL');
    await publishLog(`Deployment failed: ${(err as Error).message}`);
    publishActivity(
      'failed',
      'generation_failed',
      'Deployment failed',
      String((err as Error).message).slice(0, 300),
      'error'
    );
    setTimeout(() => process.exit(1), 500);
  }
}

init();