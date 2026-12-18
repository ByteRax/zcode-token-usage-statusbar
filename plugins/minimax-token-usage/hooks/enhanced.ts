import type { RenderTree } from '@minimax/mcode-plugin-extension';
import type { HoverRequest, QueryView, Request, SpeedRequest } from './state';

export const supported = false;

export function section(_view: QueryView): RenderTree {
  return [];
}

export async function request(_request: Request): Promise<void> {}

export async function sampleSpeed(_request: SpeedRequest): Promise<void> {}

export async function sampleHover(_request: HoverRequest): Promise<void> {}

export type KeepHoverRequest = Pick<HoverRequest, 'sessionId' | 'currentSession' | 'now' | 'after' | 'read' | 'save' | 'snapshot' | 'call'> & {
  invalidate?: () => void;
};

export async function keepHover(_request: KeepHoverRequest): Promise<void> {}

export function cancel(_sessionId: string): void {}
