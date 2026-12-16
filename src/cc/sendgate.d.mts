export function yesFile(): string;
export function asksToSend(text: unknown): boolean;
export function grant(question: string, now?: number): void;
export function revoke(): void;
export function sends(text: string, cwd?: string): boolean;
export function sendGate(input: any, texts?: (command: string, cwd: string) => string[]): any;
export function isYesFileEdit(input: any): boolean;
