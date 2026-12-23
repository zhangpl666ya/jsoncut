export const EXES: Record<string, { source: string; build: string }>;
export function stampOf(source: string): string;
export function isBuiltFrom(exe: string, source: string): boolean;
export function staleExes(root: string): string[];
