import { Router, Request, Response } from 'express';
import { Prisma, PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { optionalAuth } from './auth';

const prisma = new PrismaClient();
export const conversationsRouter = Router();

// Stage A: Create conversation in PREPARING state (no Project created yet, no LLM tokens spent)
conversationsRouter.post('/', optionalAuth, async (req: Request, res: Response) => {
  const parsed = z.object({ initialPrompt: z.string().min(1) }).safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'initialPrompt is required' });
  }
  const { initialPrompt } = parsed.data;
  const initialMessages = [
    { id: `u_${Date.now()}`, role: 'user', text: initialPrompt },
    {
      id: `a_${Date.now() + 1}`,
      role: 'assistant',
      text: 'I understand your requirements. Click **Start Project** below to initialize the workspace and generate your application.',
      isPreparation: true,
    },
  ];

  const conv = await prisma.conversation.create({
    data: {
      userId: req.user?.userId || null,
      initialPrompt,
      status: 'PREPARING',
      messages: initialMessages,
    },
  });

  return res.status(201).json({ conversation: conv });
});

// Recover conversation by projectId
conversationsRouter.get('/by-project/:projectId', optionalAuth, async (req: Request, res: Response) => {
  const conv = await prisma.conversation.findUnique({ where: { projectId: req.params.projectId } });
  if (!conv) return res.status(404).json({ error: 'Conversation not found' });
  return res.json({ conversation: conv });
});

// Rename project
conversationsRouter.patch('/projects/:id', optionalAuth, async (req: Request, res: Response) => {
  const parsed = z.object({ name: z.string().min(1).max(100) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Valid name is required' });
  const updated = await prisma.project.update({
    where: { id: req.params.id },
    data: { name: parsed.data.name.trim() },
  });
  return res.json({ project: updated });
});

// Delete project and its conversation
conversationsRouter.delete('/projects/:id', optionalAuth, async (req: Request, res: Response) => {
  await prisma.conversation.deleteMany({ where: { projectId: req.params.id } });
  await prisma.deployment.deleteMany({ where: { projectId: req.params.id } });
  await prisma.project.delete({ where: { id: req.params.id } });
  return res.json({ deleted: true });
});

// Recover conversation + project state after refresh
conversationsRouter.get('/:id', optionalAuth, async (req: Request, res: Response) => {
  const conv = await prisma.conversation.findUnique({ where: { id: req.params.id } });
  if (!conv) return res.status(404).json({ error: 'Conversation not found' });
  return res.json({ conversation: conv });
});

// Stage B: Idempotent Start Project (prevents duplicate projects on double-click/concurrency)
conversationsRouter.post('/:id/start-project', optionalAuth, async (req: Request, res: Response) => {
  const conv = await prisma.conversation.findUnique({ where: { id: req.params.id } });
  if (!conv) return res.status(404).json({ error: 'Conversation not found' });

  if (conv.projectId) {
    return res.json({ projectId: conv.projectId, conversation: conv, alreadyStarted: true });
  }

  const slug = `ai-${conv.id.slice(0, 8)}`;
  const project = await prisma.project.create({
    data: {
      name: conv.initialPrompt.slice(0, 48),
      subDomain: slug,
      sourceType: 'AI',
      userId: req.user?.userId || conv.userId || null,
    },
  });

  const updated = await prisma.conversation.update({
    where: { id: conv.id },
    data: { projectId: project.id, status: 'ACTIVE' },
  });

  return res.status(201).json({ projectId: project.id, conversation: updated, alreadyStarted: false });
});

// Append message to existing conversation
conversationsRouter.post('/:id/messages', optionalAuth, async (req: Request, res: Response) => {
  const parsed = z.object({ message: z.object({ id: z.string(), role: z.string(), text: z.string() }) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid message' });

  const conv = await prisma.conversation.findUnique({ where: { id: req.params.id } });
  if (!conv) return res.status(404).json({ error: 'Conversation not found' });

  const existing = Array.isArray(conv.messages) ? (conv.messages as Array<Record<string, unknown>>) : [];
  const updated = await prisma.conversation.update({
    where: { id: conv.id },
    data: { messages: [...existing, parsed.data.message] as unknown as Prisma.InputJsonValue },
  });

  return res.json({ conversation: updated });
});
