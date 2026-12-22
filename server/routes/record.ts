import type { RouteHandler } from './context.ts';
import { getRecordingState } from '../recorder.ts';

export const handleRecordRoutes: RouteHandler = async () => false;

export function isRecordingActive(): boolean {
  const { status } = getRecordingState();
  return status === 'recording' || status === 'finishing';
}
