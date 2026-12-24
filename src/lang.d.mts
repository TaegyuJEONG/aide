export function isEn(): boolean;
export function needsEn(t: unknown): boolean;
export function cached(text: string): string | null;
export function translate(texts: string[]): Promise<string[]>;
export function english<T>(value: T, missing: string[], keepKeys?: string[]): T;
export function L(ko: string, en: string): string;
export const PENDING: string;
export const UNAVAILABLE: string;
