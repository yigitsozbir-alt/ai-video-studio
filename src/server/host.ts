import { isIP } from 'node:net';
import { config } from './config.ts';

/**
 * Another website can point its own name at this computer. To the browser its
 * pages and the app are then the same website, and it could use the app as if
 * it were a page of it. What gives it away is the name, which the browser sends
 * along. So names that anybody can register are only answered when the settings
 * say that they belong to the app.
 */

/** Names without a dot and with these endings only exist within a network. */
const LOCAL_NAME = /^([^.]+|.+\.(localhost|local|lan|internal|home\.arpa))$/;

/** `host` is what the browser sent. Programs may leave it out, and have no other websites open. */
export function isOwnHost(host: string | null): boolean {
  if (host === null) return true;
  const address = `http://${host}`;
  if (!URL.canParse(address)) return false;
  const { hostname } = new URL(address);
  const isAddress = isIP(hostname.replace(/^\[(.*)\]$/, '$1')) !== 0;
  return isAddress || LOCAL_NAME.test(hostname) || hostname === config.appUrl?.hostname;
}

/** Tells whoever runs the app how to use it under a name. */
export function explainHost(host: string): string {
  return `Uygulama ${host} adresiyle kullanılamaz. Adres sizinse sunucudaki APP_URL ayarına tarayıcıda görünen adresi yazıp (örneğin https://${host}) uygulamayı yeniden başlatın.`;
}
