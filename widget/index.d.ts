export interface SaathiOptions {
  /** Origin of the AU Saathi service, e.g. https://saathi.au.bank.in */
  api: string;
  lang?: 'auto' | 'en' | 'hi' | 'hinglish';
  position?: 'bottom-right' | 'bottom-left';
  /** Brand colours as #rrggbb; default to the server-side configuration. */
  primary?: string;
  accent?: string;
  /** 'hidden' removes the floating button; open the panel with AUSaathi.open(). */
  launcher?: 'hidden';
  open?: boolean;
}
export interface SaathiApi {
  open(): void;
  close(): void;
  ask(question: string): void;
  on(event: 'open' | 'close' | 'ask' | 'answer' | 'feedback' | 'error', handler: (data?: unknown) => void): void;
  version: string;
}
export function loadSaathi(options: SaathiOptions): Promise<SaathiApi | null>;
export default loadSaathi;
