import { randomUUID } from 'crypto';

export type AgentStage =
  | 'queued'
  | 'planning'
  | 'generating'
  | 'coding'
  | 'verifying'
  | 'fixing_build'
  | 'visual_qa'
  | 'fixing_design'
  | 'saving'
  | 'deploying'
  | 'done'
  | 'failed';

export type AgentEventType =
  | 'generation_started'
  | 'generation_completed'
  | 'generation_failed'
  | 'stage_changed'
  | 'thinking'
  | 'tool_call'
  | 'model_selected'
  | 'provider_retry'
  | 'provider_fallback'
  | 'file_created'
  | 'file_modified'
  | 'command_started'
  | 'command_finished'
  | 'sandbox_status'
  | 'screenshot_captured'
  | 'critique_scored'
  | 'error';

export type AgentEventStatus = 'running' | 'success' | 'warning' | 'error';

export interface AgentActivityEvent {
  id: string;
  generationId: string;
  projectId: string;
  timestamp: number;
  stage: AgentStage;
  type: AgentEventType;
  status: AgentEventStatus;
  title: string;
  detail?: string;
  provider?: string;
  model?: string;
  file?: string;
  command?: string;
  durationMs?: number;
}

export type AgentActivityInput = Omit<AgentActivityEvent, 'id' | 'timestamp' | 'generationId' | 'projectId'> & {
  status?: AgentEventStatus;
};

export interface ActivityContext {
  generationId: string;
  projectId: string;
  emit: (input: AgentActivityInput) => void;
}

export type AgentEventPublisher = (event: AgentActivityEvent) => void | Promise<void>;

export function createActivityContext(
  generationId: string,
  projectId: string,
  publish: AgentEventPublisher
): ActivityContext {
  return {
    generationId,
    projectId,
    emit: (input) => {
      const event: AgentActivityEvent = {
        ...input,
        status: input.status || 'running',
        id: randomUUID(),
        timestamp: Date.now(),
        generationId,
        projectId,
      };
      // Publishing must never break generation: swallow sync/async errors.
      try {
        const result = publish(event);
        if (result instanceof Promise) result.catch(() => {});
      } catch {
        // ignore
      }
    },
  };
}

export function truncateDetail(text: string, max = 300): string {
  const clean = String(text).replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}
