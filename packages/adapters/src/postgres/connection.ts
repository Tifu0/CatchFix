/**
 * Asks for the identity of the server to be checked. Hosts give `sslmode=require`, which the driver
 * treats like this today, but it has announced that it will stop checking.
 */
export const verifyServer = (connectionString: string): string =>
  connectionString.replace(/([?&]sslmode=)(?:prefer|require|verify-ca)(?=&|$)/, '$1verify-full');
