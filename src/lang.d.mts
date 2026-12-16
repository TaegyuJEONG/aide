export function isEn(): boolean;
export function needsEn(t: unknown): boolean;
export function cached(text: string): string | null;
export function translate(texts: string[]): Promise<string[]>;
export function english<T>(value: T, missing: string[], keepKeys?: string[]): T;
