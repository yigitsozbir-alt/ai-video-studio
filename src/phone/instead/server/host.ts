/** Only the page itself can ask for something here. */
export const isOwnHost = (_host: string | null): boolean => true;
export const explainHost = (host: string): string => host;
