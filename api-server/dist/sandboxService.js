"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getSandboxProvider = getSandboxProvider;
const instabox_sdk_1 = require("@insforge/instabox-sdk");
const agentActivity_1 = require("./agentActivity");
const MAX_SANDBOX_FIX_RETRIES = 2;
const SANDBOX_WORKDIR = '/workspace';
class InstaBoxSandboxProvider {
    name = 'instabox';
    async verifyProjectBuild(initialFiles, onFixAttempt, activity) {
        const apiKey = process.env.INSTABOX_API_KEY;
        if (!apiKey) {
            activity?.emit({
                stage: 'verifying',
                type: 'sandbox_status',
                status: 'warning',
                title: 'Sandbox skipped — no INSTABOX_API_KEY configured',
                detail: 'Continuing without build verification',
            });
            return {
                files: initialFiles,
                verified: false,
                sandboxProvider: 'none',
                attempts: 0,
            };
        }
        const template = process.env.INSTABOX_TEMPLATE || 'agent-browser';
        let sandbox;
        try {
            sandbox = await instabox_sdk_1.Sandbox.create(template, { apiKey });
        }
        catch (err) {
            // Sandbox unavailable (bad key/template/quota/network) must never kill
            // generation — degrade to unverified, same as the no-key path above.
            console.warn(`[InstaBox] Sandbox creation failed, continuing unverified: ${err.message}`);
            activity?.emit({
                stage: 'verifying',
                type: 'sandbox_status',
                status: 'warning',
                title: 'Sandbox unavailable — continuing without verification',
                detail: (0, agentActivity_1.truncateDetail)(err.message),
            });
            return {
                files: initialFiles,
                verified: false,
                sandboxProvider: 'none',
                attempts: 0,
                lastError: err.message,
            };
        }
        let currentFiles = initialFiles;
        let lastError = '';
        activity?.emit({
            stage: 'verifying',
            type: 'sandbox_status',
            status: 'success',
            title: 'Sandbox VM ready',
            detail: `Template: ${template}`,
        });
        try {
            await sandbox.commands.run(`mkdir -p ${SANDBOX_WORKDIR}`);
            for (let attempt = 1; attempt <= MAX_SANDBOX_FIX_RETRIES + 1; attempt++) {
                activity?.emit({
                    stage: 'verifying',
                    type: 'tool_call',
                    status: 'running',
                    title: `Copying ${currentFiles.length} files into sandbox`,
                    detail: `${SANDBOX_WORKDIR} (attempt ${attempt})`,
                });
                for (const file of currentFiles) {
                    const cleanPath = file.path.replace(/^\/+/, '');
                    await sandbox.files.write(`${SANDBOX_WORKDIR}/${cleanPath}`, file.content);
                }
                const cmd = attempt === 1
                    ? `cd ${SANDBOX_WORKDIR} && npm install --no-audit --no-fund && npx tsc --noEmit && npm run build`
                    : `cd ${SANDBOX_WORKDIR} && npx tsc --noEmit && npm run build`;
                activity?.emit({
                    stage: 'verifying',
                    type: 'command_started',
                    status: 'running',
                    title: attempt === 1 ? 'Installing & building in sandbox' : 'Rebuilding in sandbox',
                    detail: `Attempt ${attempt}`,
                    command: cmd,
                });
                const startedAt = Date.now();
                const result = await this.runSafe(sandbox, cmd);
                activity?.emit({
                    stage: 'verifying',
                    type: 'command_finished',
                    status: result.exitCode === 0 ? 'success' : 'error',
                    title: `Build ${result.exitCode === 0 ? 'passed' : 'failed'} (attempt ${attempt})`,
                    detail: (0, agentActivity_1.truncateDetail)([result.stderr, result.stdout].filter(Boolean).join('\n').slice(-500)),
                    command: cmd,
                    durationMs: Date.now() - startedAt,
                });
                if (result.exitCode === 0) {
                    console.log(`[InstaBox] Build verified cleanly on attempt ${attempt}`);
                    activity?.emit({
                        stage: 'verifying',
                        type: 'sandbox_status',
                        status: 'success',
                        title: 'Build verified in sandbox',
                        detail: `Passed on attempt ${attempt}`,
                    });
                    return {
                        files: currentFiles,
                        verified: true,
                        sandboxProvider: this.name,
                        attempts: attempt,
                    };
                }
                lastError = [result.stderr, result.stdout].filter(Boolean).join('\n').slice(-4000);
                console.warn(`[InstaBox] Attempt ${attempt} failed:\n${lastError}`);
                if (!onFixAttempt || attempt > MAX_SANDBOX_FIX_RETRIES) {
                    break;
                }
                activity?.emit({
                    stage: 'fixing_build',
                    type: 'thinking',
                    status: 'warning',
                    title: `Build failed — asking AI to fix (attempt ${attempt})`,
                    detail: (0, agentActivity_1.truncateDetail)(lastError, 400),
                });
                currentFiles = await onFixAttempt(lastError, currentFiles);
            }
            activity?.emit({
                stage: 'verifying',
                type: 'sandbox_status',
                status: 'warning',
                title: 'Sandbox verification did not pass',
                detail: (0, agentActivity_1.truncateDetail)(lastError, 400),
            });
            return {
                files: currentFiles,
                verified: false,
                sandboxProvider: this.name,
                attempts: MAX_SANDBOX_FIX_RETRIES + 1,
                lastError,
            };
        }
        finally {
            activity?.emit({
                stage: 'verifying',
                type: 'sandbox_status',
                status: 'running',
                title: 'Deleting sandbox VM',
            });
            await sandbox.delete?.().catch(() => { });
        }
    }
    async runSafe(sandbox, cmd) {
        try {
            const res = await sandbox.commands.run(cmd);
            return {
                exitCode: res.exitCode,
                stdout: res.stdout || '',
                stderr: res.stderr || '',
            };
        }
        catch (err) {
            if (err instanceof instabox_sdk_1.CommandExitError) {
                return {
                    exitCode: err.exitCode,
                    stdout: err.stdout || '',
                    stderr: err.stderr || err.message,
                };
            }
            throw err;
        }
    }
}
function getSandboxProvider() {
    return new InstaBoxSandboxProvider();
}
