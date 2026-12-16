import { getServers, setServers } from 'dns';

/**
 * On some Windows PCs Node finds no DNS server and falls back to 127.0.0.1, so
 * the mongodb+srv lookup fails with "querySrv ECONNREFUSED". Local development
 * only: Linux servers may really run a resolver on a loopback address.
 */
export function fixWindowsLoopbackDns(): void {
  const servers = getServers();
  if (
    process.platform === 'win32' &&
    servers.every((server) => server === '127.0.0.1')
  ) {
    setServers(['1.1.1.1', '8.8.8.8']);
  }
}
