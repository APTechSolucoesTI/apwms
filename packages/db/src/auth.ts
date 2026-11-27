import { hash } from '@node-rs/argon2';

/** Hash de senha com Argon2id (mesmos parâmetros do APMail). */
export const hashPassword = (value: string) =>
  hash(value, { algorithm: 2, memoryCost: 19456, timeCost: 2, parallelism: 1 });
